"""Verified v1 HTTP adapter; independent live authorities remain unavailable."""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from ipaddress import ip_address
import os
import math
import re
import tempfile
from pathlib import Path
import time
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse, Response

from .contract import ApiFailure
from . import artifacts, contract
from .security import ServiceSecrets, admit_request, authorize, request_principal, authenticate, bounded_body


@dataclass(frozen=True)
class ApiSettings:
    secrets: ServiceSecrets = field(default_factory=ServiceSecrets, repr=False)

    def __post_init__(self):
        if type(self.secrets) is not ServiceSecrets:
            raise ApiFailure('NOT_READY')

    @classmethod
    def from_env(cls):
        def tokens(prefix):
            result = []
            for suffix in ('SECRET_FILE', 'PREVIOUS_SECRET_FILE'):
                path = os.environ.get(prefix+suffix)
                if path is None:
                    continue
                try:
                    with Path(path).open('rb') as stream:
                        raw = stream.read(515)
                    if len(raw) > 514:
                        raise ApiFailure('NOT_READY')
                    if raw.endswith(b'\r\n'):
                        raw = raw[:-2]
                    elif raw.endswith(b'\n'):
                        raw = raw[:-1]
                    result.append(raw.decode('ascii', errors='strict'))
                except (OSError, UnicodeError, ValueError):
                    raise ApiFailure('NOT_READY') from None
            return tuple(result)
        return cls(ServiceSecrets(tokens('KAG_HTTP_QUERY_'), tokens('KAG_HTTP_INSPECT_'),
                                  tokens('KAG_HTTP_CREDENTIALS_WRITE_'), tokens('KAG_HTTP_PROVIDER_TEST_'),
                                  tokens('KAG_HTTP_CONFIG_APPLY_'), tokens('KAG_HTTP_BENCHMARK_WRITE_')))


def _failure(request: Request, code: str, *, status=None, extra=None):
    failure = ApiFailure(code)
    body = {'request_id': request.state.request_id,
            'error': {'code': failure.code, 'message': failure.message, 'retryable': failure.retryable},
            'native_state': failure.native_state}
    if extra:
        body.update(extra)
    response_status = failure.status if status is None else status
    if request.method == 'POST' and request.scope['path'] == '/v1/query':
        print('KAG_QUERY_FAILURE '+json.dumps({
            'request_id': request.state.request_id, 'code': failure.code, 'status': response_status,
            'elapsed_ms': round(max(0, time.monotonic()-getattr(request.state, 'request_started', time.monotonic()))*1000, 3)
        }), flush=True)
    headers = {'WWW-Authenticate':'Bearer'} if response_status == 401 else (
        {'Retry-After':'1'} if failure.code == 'CONCURRENCY_LIMIT' else None)
    return JSONResponse(body,status_code=response_status,headers=headers)


class _SafeHTTP:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return
        from .runtime import RuntimeFailure
        scope.setdefault('state', {})['request_id'] = str(uuid4())
        scope['state']['request_started'] = time.monotonic()
        started = False

        async def authority():
            if time.monotonic() >= scope['state']['request_deadline']:
                raise ApiFailure('QUERY_TIMEOUT')
            if scope['state'].get('query_verified'):
                from .runtime import _today
                if _today() != scope['state']['query_as_of']:
                    raise ApiFailure('DATE_BOUNDARY_CHANGED')
            try:
                await asyncio.wait_for(asyncio.to_thread(scope['state']['authority_guard']),
                    scope['state']['request_deadline']-time.monotonic())
            except asyncio.TimeoutError:
                raise ApiFailure('QUERY_TIMEOUT') from None

        async def safe_send(message):
            nonlocal started
            verified = scope['state'].get('query_verified') or scope['state'].get('retrieve_verified')
            if verified:
                await authority()
            if message['type'] == 'http.response.start':
                started = True
                headers = [(k, v) for k, v in message.get('headers', [])
                           if k.lower() not in (b'x-request-id', b'cache-control')]
                message = {**message, 'headers': headers+[
                    (b'x-request-id', scope['state']['request_id'].encode('ascii')),
                    (b'cache-control', b'no-store')]}
            if verified:
                midnight_deadline = scope['state']['request_deadline']
                if scope['state'].get('query_verified'):
                    now = datetime.now(ZoneInfo('Asia/Saigon'))
                    midnight = datetime.combine(now.date()+timedelta(days=1),datetime.min.time(),now.tzinfo)
                    midnight_deadline = time.monotonic()+(midnight-now).total_seconds()
                delivery = asyncio.create_task(send(message))
                try:
                    while not delivery.done():
                        left = min(scope['state']['request_deadline'],midnight_deadline)-time.monotonic()
                        if left <= 0:
                            raise ApiFailure('DATE_BOUNDARY_CHANGED' if midnight_deadline < scope['state']['request_deadline']
                                             else 'QUERY_TIMEOUT')
                        await asyncio.wait({delivery},timeout=min(.02,left))
                        if not delivery.done():
                            await authority()
                    delivery.result()
                finally:
                    if not delivery.done():
                        delivery.cancel()
                    await asyncio.gather(delivery,return_exceptions=True)
            else:
                await send(message)

        try:
            await self.app(scope, receive, safe_send)
        except (ApiFailure, RuntimeFailure) as exc:
            if not started:
                scope['state']['query_verified'] = False
                scope['state']['retrieve_verified'] = False
                response = _failure(Request(scope), exc.code)
                await response(scope, receive, safe_send)
        except Exception:
            if not started:
                scope['state']['query_verified'] = False
                scope['state']['retrieve_verified'] = False
                response = _failure(Request(scope), 'INTERNAL_ERROR')
                await response(scope, receive, safe_send)


class _QueryStream(Response):
    """One producer and one ASGI sender. The query owns the disconnect watcher."""
    media_type = 'application/x-ndjson'

    def __init__(self, request, query):
        super().__init__(media_type=self.media_type)
        self.request, self.query = request, query
        del self.headers['content-length']

    async def __call__(self, scope, receive, send):
        from kag.legal_prompts import _CHAT_ANSWER, _CHAT_PROGRESS
        request = self.request
        request_id = request.headers.get('x-chat-request-id', request.state.request_id)
        try:
            if len(request.headers.getlist('x-chat-request-id')) > 1 or str(UUID(request_id)) != request_id:
                raise ValueError
        except ValueError:
            raise ApiFailure('INVALID_REQUEST') from None

        stream_answer = request.headers.get('x-chat-answer-stream') == '1'
        titles = {'retrieval':'Tra cứu căn cứ', 'selection':'Chọn căn cứ', 'synthesis':'Tổng hợp câu trả lời', 'checks':'Kiểm tra kết quả'}
        loop = asyncio.get_running_loop()
        # Up to three prepared queries and the original, plus selection, synthesis and checks (and bounded answer deltas when opted in).
        queue = asyncio.Queue(maxsize=0 if stream_answer else 17)
        seen = set()
        answer_seq = 0
        answer_chars = 0

        def progress(stage, status, detail, sources, step_id):
            key = step_id, status
            if stage not in titles or status not in ('running','completed') or key in seen or len(seen) >= 16:
                return
            seen.add(key)
            event = dict(schemaVersion=1, requestId=request_id, sequence=len(seen), stepId=step_id,
                         stage=stage, status=status, title=titles[stage], detail=detail)
            if sources:
                event['sources'] = sources
            queue.put_nowait({'type':'progress', 'progress':event})

        def on_answer(kind, data):
            nonlocal answer_seq, answer_chars
            if kind not in ('answer_start', 'answer_delta', 'answer_replace') or answer_seq >= 8000:
                return
            if kind == 'answer_delta':
                delta = data.get('delta', '')
                if not isinstance(delta, str) or not delta or answer_chars + len(delta) > 20000:
                    return
                answer_chars += len(delta)
            elif kind == 'answer_replace':
                content = data.get('content', '')
                if not isinstance(content, str) or len(content) > 20000:
                    return
                answer_chars = len(content)
            answer_seq += 1
            event = dict(schemaVersion=1, requestId=request_id, sequence=answer_seq, **data)
            queue.put_nowait({'type': kind, 'answer': event})

        async def run():
            progress_token = _CHAT_PROGRESS.set(lambda *args: loop.call_soon_threadsafe(progress, *args))
            answer_token = _CHAT_ANSWER.set(lambda kind, data: loop.call_soon_threadsafe(on_answer, kind, data)) if stream_answer else None
            try:
                return await self.query(request)
            finally:
                if answer_token is not None:
                    _CHAT_ANSWER.reset(answer_token)
                _CHAT_PROGRESS.reset(progress_token)
                loop.call_soon(queue.put_nowait, None)

        async def deliver(message):
            remaining = request.state.request_deadline-time.monotonic()
            if remaining <= 0:
                raise ApiFailure('QUERY_TIMEOUT')
            try:
                await asyncio.wait_for(send(message), remaining)
            except asyncio.TimeoutError:
                raise ApiFailure('QUERY_TIMEOUT') from None

        task = asyncio.create_task(run())
        started = False
        try:
            while True:
                event = await queue.get()
                if event is None:
                    final = task.result()
                    chunk = b'{"type":"result","result":'+final.body+b'}\n'
                else:
                    chunk = json.dumps(event, ensure_ascii=False, separators=(',',':')).encode()+b'\n'
                if not started:
                    self.headers.update(request.state.stream_pins)
                    await deliver({'type':'http.response.start','status':200,'headers':self.raw_headers})
                    started = True
                await deliver({'type':'http.response.body','body':chunk,'more_body':event is not None})
                if event is None:
                    return
        except ApiFailure as exc:
            if not started:
                raise
            request.state.query_verified = False
            error = json.dumps({'type':'error', 'error':{'code':exc.code}}).encode()+b'\n'
            # The deadline may just have expired. Never wait on an unresponsive peer.
            await asyncio.wait_for(send({'type':'http.response.body','body':error,'more_body':False}), 1)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


class _ContextStream(Response):
    """NDJSON stream for direct conversational answers from /v1/chat/context/stream."""
    media_type = 'application/x-ndjson'

    def __init__(self, request, work):
        super().__init__(media_type=self.media_type)
        self.request, self.work = request, work
        del self.headers['content-length']

    async def __call__(self, scope, receive, send):
        from kag.legal_prompts import _CHAT_ANSWER
        request = self.request
        request_id = request.headers.get('x-chat-request-id', request.state.request_id)
        try:
            if len(request.headers.getlist('x-chat-request-id')) > 1 or str(UUID(request_id)) != request_id:
                raise ValueError
        except ValueError:
            raise ApiFailure('INVALID_REQUEST') from None

        loop = asyncio.get_running_loop()
        # Direct replies/clarifications are capped at 500 UTF-16 chars; 1024 frames safely bounds memory.
        queue = asyncio.Queue(maxsize=1024)
        sequence = 0

        def on_answer(kind, data):
            nonlocal sequence
            if kind not in ('answer_start', 'answer_delta', 'answer_replace') or sequence >= 1000:
                return
            sequence += 1
            event = dict(schemaVersion=1, requestId=request_id, sequence=sequence, **data)
            queue.put_nowait({'type': kind, 'answer': event})

        async def run():
            token = _CHAT_ANSWER.set(lambda kind, data: loop.call_soon_threadsafe(on_answer, kind, data))
            try:
                return await self.work(request)
            finally:
                _CHAT_ANSWER.reset(token)
                loop.call_soon(queue.put_nowait, None)

        async def deliver(message):
            deadline = getattr(request.state, 'request_deadline', time.monotonic() + 60)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ApiFailure('QUERY_TIMEOUT')
            try:
                await asyncio.wait_for(send(message), remaining)
            except asyncio.TimeoutError:
                raise ApiFailure('QUERY_TIMEOUT') from None

        task = asyncio.create_task(run())
        started = False
        try:
            while True:
                event = await queue.get()
                if event is None:
                    final = task.result()
                    chunk = json.dumps({'type': 'result', 'result': final}, ensure_ascii=False, separators=(',', ':')).encode() + b'\n'
                else:
                    chunk = json.dumps(event, ensure_ascii=False, separators=(',', ':')).encode() + b'\n'
                if not started:
                    await deliver({'type': 'http.response.start', 'status': 200, 'headers': self.raw_headers})
                    started = True
                await deliver({'type': 'http.response.body', 'body': chunk, 'more_body': event is not None})
                if event is None:
                    return
        except Exception as exc:
            if not started:
                raise
            code = exc.code if isinstance(exc, ApiFailure) else 'INTERNAL_ERROR'
            error = json.dumps({'type': 'error', 'error': {'code': code}}).encode() + b'\n'
            await asyncio.wait_for(send({'type': 'http.response.body', 'body': error, 'more_body': False}), 1)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


def _local(request: Request) -> bool:
    try:
        return request.client is not None and ip_address(request.client.host).is_loopback
    except ValueError:
        return False


def _verify_retrieve_items(items, release, reader):
    from kag.vector_contract import TARGETS
    if type(items) is not list:
        raise ApiFailure('INVALID_NATIVE_RESULT')
    if len(items) > 110:
        raise ApiFailure('RESULT_LIMIT_EXCEEDED')
    try:
        contract._json_value(items)
    except (ValueError,RecursionError):
        raise ApiFailure('INVALID_NATIVE_RESULT') from None
    catalog = {}
    relations = set()
    schema = artifacts._json(release.contract_bytes)
    for record in release.records:
        catalog.setdefault((record.entity_type,record.entity_id),{})[record.field] = record
        for relation in record.graph_context:
            relations.add((tuple(relation['from']),relation['predicate'],tuple(relation['to'])))
    indexes = reader.indexes()
    fields = {'entity_type','entity_id','doc_id','unit_id','sign_id','source_texts',
              'score','vector_sources','graph_context'}
    def score(value):
        return type(value) in (int,float) and 0<=value<=1 and math.isfinite(value)
    seen = set()
    for item in items:
        if (type(item) is not dict or set(item)!=fields
                or any(not contract._text(item[k]) or not item[k] for k in ('entity_type','entity_id'))
                or type(item['source_texts']) is not dict or type(item['vector_sources']) is not list
                or type(item['graph_context']) is not list
                or (item['score'] is not None and not score(item['score']))):
            raise ApiFailure('INVALID_NATIVE_RESULT')
        key = item['entity_type'],item['entity_id']
        records = catalog.get(key)
        if not records:
            raise ApiFailure('SOURCE_VALIDATION_FAILED')
        reference = next(iter(records.values()))
        if (any(item[k]!=getattr(reference,k) for k in ('doc_id','unit_id','sign_id'))
                or key in seen):
            raise ApiFailure('SOURCE_VALIDATION_FAILED')
        seen.add(key)
        kind = key[0].removeprefix(release.schema_contract.namespace+'.')
        targets = dict(TARGETS[kind])
        # Catalog metadata uses logical names; native preserves physical names and empty Text.
        texts = {row['schema_name']:reference.metadata.get(row['logical_name'])
                 for row in schema['node_properties'][kind] if row['schema_name'] in targets}
        if (set(item['source_texts'])!=set(targets)
                or item['source_texts']!=texts):
            raise ApiFailure('SOURCE_VALIDATION_FAILED')
        properties = set()
        for source in item['vector_sources']:
            if (type(source) is not dict or set(source)!={'property','score','index'}
                    or not contract._text(source['property']) or not score(source['score'])
                    or not contract._text(source['index']) or not source['index']):
                raise ApiFailure('INVALID_NATIVE_RESULT')
            prop = source['property']
            if prop not in targets or prop in properties:
                raise ApiFailure('SOURCE_VALIDATION_FAILED')
            properties.add(prop)
            matched = [i for i in indexes if i.get('labelsOrTypes')==[key[0]]
                       and i.get('properties')==[targets[prop]] and i.get('type')=='VECTOR']
            if len(matched)!=1 or matched[0].get('name')!=source['index']:
                raise ApiFailure('SOURCE_VALIDATION_FAILED')
        if ((item['score'] is None) != (not item['vector_sources'])
                or (item['vector_sources'] and item['score']!=max(s['score'] for s in item['vector_sources']))
                or (item['score'] is None and not item['graph_context'])):
            raise ApiFailure('INVALID_NATIVE_RESULT')
        contexts = set()
        for relation in item['graph_context']:
            if (type(relation) is not dict or set(relation)!={'from','predicate','to'}
                    or not contract._text(relation['predicate'])
                    or any(type(relation[s]) is not list or len(relation[s])!=2
                           or any(not contract._text(v) or not v for v in relation[s]) for s in ('from','to'))):
                raise ApiFailure('INVALID_NATIVE_RESULT')
            source,target = tuple(relation['from']),tuple(relation['to'])
            identity = source,relation['predicate'],target
            if (identity not in relations or key not in (source,target)
                    or source not in catalog or target not in catalog or identity in contexts):
                raise ApiFailure('SOURCE_VALIDATION_FAILED')
            contexts.add(identity)


def create_app(settings: ApiSettings | None = None, runtime_factory=None, *, enable_sample_routes=False) -> FastAPI:
    if type(enable_sample_routes) is not bool:
        raise ApiFailure('NOT_READY')
    settings = ApiSettings.from_env() if settings is None else settings
    if type(settings) is not ApiSettings:
        raise ApiFailure('NOT_READY')

    @asynccontextmanager
    async def lifespan(application):
        if not (settings.secrets.query_tokens or settings.secrets.inspect_tokens):
            yield
            return
        from .runtime import RuntimeSupervisor, initialize_runtime
        application.state.runtime_supervisor = RuntimeSupervisor()
        supervisor=application.state.runtime_supervisor
        supervisor.load_llm_config(settings.secrets)
        pending=(supervisor._llm_config or {}).get('serving_pending')
        if pending and pending['code'] is None:
            application.state.interrupted_serving=pending['selected']
            try:
                fail_serving(supervisor,pending,'SERVING_RUNTIME_INTERRUPTED')
                application.state.interrupted_serving=None
            except ApiFailure as error:
                print('KAG_SERVING recovery_error='+error.code,flush=True)
        try:
            initialize_runtime()
        except Exception:
            application.state.runtime_supervisor.closed = True
        try:
            from .inspection import solver_defaults
            application.state.solver_defaults = solver_defaults()
        except Exception:
            application.state.solver_defaults = None
        if application.state.solver_defaults is not None:
            defaults = application.state.solver_defaults
            application.state.runtime_supervisor.load_chat_config({key: defaults[key] for key in ('top_k', 'expand')})
        else:
            application.state.runtime_supervisor._chat_error = 'CONFIG_INVALID'
        try:
            selected=(application.state.runtime_supervisor._llm_config or {}).get('serving')
            application.state.serving_release, application.state.runtime_settings = load_serving(selected)
        except Exception as error:
            print('KAG_SERVING code=SERVING_RUNTIME_FAILED error_type='+type(error).__name__,flush=True)
        application.state.runtime_settings = application.state.runtime_supervisor.restore_llm_runtime(
            application.state.runtime_settings, application.state.serving_release, application.state.provider_test_policy)
        observe_serving()
        try:
            yield
        finally:
            if application.state.serving_task is not None:
                application.state.serving_task.cancel()
                try:await application.state.serving_task
                except asyncio.CancelledError:pass
            await application.state.runtime_supervisor.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, debug=False)
    app.state.http_settings = settings
    app.state.runtime_factory = runtime_factory
    app.state.serving_release = None
    app.state.runtime_settings = None
    app.state.evaluation_root = None
    app.state.provider_test_policy = None
    app.state.serving_task = None
    app.state.serving_pending = False
    app.state.interrupted_serving = None
    from .inspection import configuration_view
    app.state.config_snapshot = configuration_view({}, {})
    app.state.solver_defaults = None
    app.add_middleware(_SafeHTTP)

    def load_serving(selected):
        from .runtime import RuntimeSettings
        from kag.builder.serving import release_root
        if selected is None:
            return None,None
        release=artifacts.load_release(release_root(selected['release_id']),selected['release_id'])
        return release,RuntimeSettings(secrets=settings.secrets,production=True,
            dimension=release.descriptor['dimension'],release_id=release.release_id,
            source_snapshot_id=release.descriptor['source_snapshot_id'],webapp_snapshot_id=release.descriptor['webapp_snapshot_id'],
            broker_url='http://openspg-server:8010',broker_token=settings.secrets.inspect_tokens[0])

    def worker_request(path,request,body=None,*,benchmark=False,stop=False):
        import json
        from urllib.request import Request as Outgoing,build_opener,ProxyHandler
        from socket import timeout
        from urllib.error import HTTPError,URLError
        from kag.verify import _NoRedirect
        values=request.headers.getlist('x-openspg-session')
        token=(settings.secrets.benchmark_write_tokens if benchmark and (body is not None or stop) else
               settings.secrets.config_apply_tokens if not benchmark and body is not None and path!='/trial' else settings.secrets.inspect_tokens)
        if not token:raise ApiFailure('SCOPE_DENIED')
        outgoing=Outgoing('http://openspg-server:8010/v1/'+('benchmark/runs' if benchmark else 'serving')+path,
            data=artifacts.canonical_json(body).encode() if body is not None else None,
            method='POST' if stop else None,
            headers={'Authorization':'Bearer '+token[0],'Content-Type':'application/json',
                'X-OpenSPG-Session':values[0] if len(values)==1 else ''})
        try:
            timeout_seconds=120 if benchmark or path in ('/trial','/preview','/deactivate') else 12 if not path else 3
            with build_opener(ProxyHandler({}),_NoRedirect()).open(outgoing,timeout=timeout_seconds) as response:
                raw=response.read((2*1024*1024 if benchmark else 245760)+1)
            if len(raw)>(2*1024*1024 if benchmark else 245760):raise ApiFailure('RESULT_LIMIT_EXCEEDED')
            return artifacts._json(raw)
        except HTTPError as error:
            try:
                failure=artifacts._json(error.read(65537))
                code=failure.get('error',{}).get('code') or failure.get('detail')
                if code=='LOCK':code='CONFIG_BUSY'
            except Exception:code=None
            if not benchmark and path in ('','/activate','/preview','/deactivate'):
                raise ApiFailure(code if code in contract._ERRORS else 'SERVING_INTERNAL_ERROR') from None
            if not benchmark and error.code>=500 and code not in ('NOT_READY','RESULT_LIMIT_EXCEEDED','SOURCE_VALIDATION_FAILED'):
                raise ApiFailure('BACKEND_UNAVAILABLE') from None
            raise ApiFailure(code if code in ('CONFIG_BUSY','CONFIG_CONFLICT','SCOPE_DENIED','DELEGATION_DENIED','RELEASE_MISMATCH','NOT_READY',
                'INVALID_REQUEST','REQUEST_TOO_LARGE','RESULT_LIMIT_EXCEEDED','SOURCE_VALIDATION_FAILED') else 'NOT_READY') from None
        except (URLError,TimeoutError) as error:
            if benchmark:raise
            if path in ('','/activate','/preview','/deactivate'):
                raise ApiFailure('BUILDER_TIMEOUT' if isinstance(getattr(error,'reason',error),timeout)
                                 else 'BUILDER_UNAVAILABLE') from None
            raise ApiFailure('BACKEND_UNAVAILABLE') from None

    def sample_guard(request, release, runtime_settings):
        if (time.monotonic() >= request.state.request_deadline
                or app.state.serving_release is not release or app.state.runtime_settings is not runtime_settings
                or app.state.http_settings.secrets != runtime_settings.secrets):
            raise ApiFailure('NOT_READY')
        if request.headers.getlist('x-kag-release-id') != [release.release_id]:
            raise ApiFailure('RELEASE_MISMATCH')
        if runtime_settings.production:
            from kag.builder.serving import validate_active_release
            validate_active_release(release)
        else:artifacts.load_sample_proof(release,runtime_settings.sample_proof_sha256,runtime_settings.reader_username)

    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        response = _failure(request, 'INVALID_REQUEST', status=exc.status_code
                            if exc.status_code in (400, 404, 405, 422) else 500)
        if exc.status_code == 405 and exc.headers:
            allow = exc.headers.get('Allow', '')
            if (type(allow) is str and len(allow) <= 64
                    and all(method in {'GET', 'HEAD', 'POST', 'OPTIONS'} for method in allow.split(', '))):
                response.headers['Allow'] = allow
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        return _failure(request, 'INVALID_REQUEST')

    @app.get('/v1/health')
    async def health(request: Request):
        params = list(request.query_params.multi_items())
        principal = None if not params and _local(request) else request_principal(request)
        if not params:
            return {'contract_version': 'h1-read-v1.0', 'status': 'alive'}
        if (len(params) != 2 or dict(params).get('mode') != 'ready'
                or set(dict(params)) != {'mode', 'capability'}
                or dict(params)['capability'] not in ('retrieve', 'retrieve-vector', 'query-v1')):
            raise ApiFailure('INVALID_REQUEST')
        capability = dict(params)['capability']
        authorize(principal, 'query' if capability == 'query-v1' else 'inspect', None)
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if capability == 'retrieve-vector' and enable_sample_routes:
            release, runtime_settings = app.state.serving_release, app.state.runtime_settings
            if type(release) is artifacts.ServingRelease and runtime_settings is not None and supervisor is not None:
                try:
                    result = await supervisor.sample_vector(request,runtime_settings,release,ready=True)
                except ApiFailure as failure:
                    if failure.code != 'NOT_READY':
                        raise
                else:
                    sample_guard(request,release,runtime_settings)
                    request.state.authority_guard = lambda:sample_guard(request,release,runtime_settings)
                    request.state.retrieve_verified = True
                    return JSONResponse(result)
        if capability in ('query-v1','retrieve'):
            release,runtime_settings=app.state.serving_release,app.state.runtime_settings
            if (type(release) is artifacts.ServingRelease and runtime_settings is not None
                    and (getattr(runtime_settings,'production',False) or enable_sample_routes and getattr(runtime_settings,'query_proof_sha256',None))
                    and supervisor is not None):
                try:
                    result=await supervisor.sample_ready(request,runtime_settings,release,
                        capability='query' if capability=='query-v1' else 'retrieve')
                except ApiFailure as failure:
                    if failure.code!='NOT_READY':raise
                    return _failure(request,'NOT_READY',extra={
                        'status':'unavailable','capability':capability,
                        'checks':{'auth':'pass',**supervisor.readiness()},
                        'provider_transport':'not_probed','production_write':'blocked'})
                sample_guard(request,release,runtime_settings)
                request.state.authority_guard=lambda:sample_guard(request,release,runtime_settings)
                return JSONResponse(result)
        checks = supervisor.readiness() if supervisor is not None else {
            'runtime': 'blocked', 'sources': 'unknown'}
        return _failure(request, 'NOT_READY', extra={
            'status': 'unavailable', 'capability': capability,
            'checks': {'auth': 'pass', **checks},
            'provider_transport': 'not_probed', 'production_write': 'blocked'})

    if not (settings.secrets.query_tokens or settings.secrets.inspect_tokens):
        return app

    def fail_serving(store,pending,code):
        store._persist_llm(dict(store._llm_config,
            serving_pending=dict(pending,embedding_test=None,code=code)))

    async def watch_serving():
        from .runtime import LLM_CONFIG_PATH
        from kag.builder.serving import model_store
        supervisor=app.state.runtime_supervisor
        while True:
            try:
                if not app.state.serving_pending and LLM_CONFIG_PATH.exists():
                    store=await asyncio.to_thread(model_store)
                    if app.state.serving_pending:continue
                    status=Path(os.environ.get('KAG_BUILDER_STATE_DIR','/builder-state'))/'serving.json'
                    operation=artifacts._json(status.read_bytes()) if status.exists() else {}
                    preparing=operation.get('state')=='PREPARING'
                    saved=store._llm_config
                    current=supervisor._llm_config
                    if (saved or {}).get('revision',0)<(current or {}).get('revision',0):continue
                    pending=(saved or {}).get('serving_pending')
                    loading=bool(pending and pending['code'] is None)
                    supervisor._serving_action=preparing or loading
                    if loading:
                        selected=pending['selected']
                        supervisor._llm_config=saved
                        if selected==app.state.interrupted_serving:
                            fail_serving(store,pending,'SERVING_RUNTIME_INTERRUPTED')
                            app.state.interrupted_serving=None
                            supervisor._llm_config=store._llm_config
                        else:
                            updated=deepcopy(saved)
                            updated.pop('serving_pending')
                            updated['serving']=selected
                            updated['tested']['embedding']=pending['embedding_test']
                            for role in ('embedding','chat'):
                                config=updated[role]
                                test=updated['tested'][role]
                                if role=='chat' and (not test or test['status']!='PASS'):
                                    old=updated['active'][role]
                                    test=(dict(old['test'],revision=updated['role_revisions'][role])
                                          if old and old['config']==config and old['test'] else None)
                                updated['active'][role]=dict(revision=updated['role_revisions'][role],
                                    config=config,test=test) if config else None
                                updated['blocked'][role]=None
                            try:
                                release=app.state.serving_release
                                if release and release.release_id==selected['release_id']:
                                    base=supervisor._llm_base_settings
                                else:
                                    print('KAG_SERVING state=LOADING project='+str(selected['project_id']),flush=True)
                                    release,base=await asyncio.to_thread(load_serving,selected)
                                store._llm_config=updated
                                try:
                                    runtime=store.restore_llm_runtime(base,release,app.state.provider_test_policy,selected=selected)
                                finally:
                                    store._llm_config=saved
                                if runtime is None:raise ApiFailure('SERVING_RUNTIME_FAILED')
                                # Commit only after loading, with no await between the disk and live selection.
                                store._persist_llm(updated)
                            except Exception as error:
                                fail_serving(store,pending,'SERVING_RUNTIME_FAILED')
                                print('KAG_SERVING code=SERVING_RUNTIME_FAILED error_type='+type(error).__name__,flush=True)
                            else:
                                app.state.serving_release,app.state.runtime_settings=release,runtime
                                supervisor._llm_bound=store._llm_bound
                                supervisor._llm_base_settings,supervisor._llm_runtime_error=base,store._llm_runtime_error
                            supervisor._llm_config=store._llm_config
                    elif saved!=current:
                        if (saved or {}).get('serving') is None and (current or {}).get('serving') is not None:
                            app.state.serving_release=app.state.runtime_settings=None
                            supervisor._llm_bound={}
                        supervisor._llm_config=saved
                    supervisor._serving_action=preparing
            except asyncio.CancelledError:raise
            except Exception:
                # A status read cannot revoke the graph already admitted by the runtime.
                pass
            await asyncio.sleep(1)

    def observe_serving():
        if app.state.serving_task is None or app.state.serving_task.done():
            app.state.serving_task=asyncio.create_task(watch_serving())

    @app.get('/v1/serving')
    async def serving_catalog(request: Request):
        authorize(request_principal(request),'inspect',None)
        if request.query_params:raise ApiFailure('INVALID_REQUEST')
        supervisor=app.state.runtime_supervisor
        value=await asyncio.to_thread(worker_request,'',request)
        models=supervisor._llm_config or {}
        current=models.get('serving')
        pending=models.get('serving_pending')
        operation=value.get('operation')
        if operation and pending and (operation['project_id'],operation['run_id'])==(
                pending['selected']['project_id'],pending['selected']['run_id']) and operation['state']!='PREPARING':
            code=pending['code']
            state='INTERRUPTED' if code=='SERVING_RUNTIME_INTERRUPTED' else 'FAILED' if code else 'PREPARING'
            value['operation']=dict(operation,state=state,code='SERVING_RUNTIME_FAILED' if code else None,result=None)
        elif operation and operation['state']=='COMPLETE' and (
                operation['result']['active']!=current or models.get('revision',0)<=operation['result']['model_revision']):
            value['operation']=dict(operation,state='PREPARING',result=None)
        value['busy']=value['busy'] or bool(value['operation'] and value['operation']['state']=='PREPARING')
        value['active']=current
        release=app.state.serving_release
        from kag.builder.serving import chat_blockers
        blockers=chat_blockers(release) if type(release) is artifacts.ServingRelease and release.release_kind=='PRODUCTION' else ['GRAPH_REQUIRED']
        if current and app.state.runtime_settings is None:
            blockers=['SERVING_RUNTIME_FAILED']
        return dict(value,runtime_ready=app.state.runtime_settings is not None,chat_blockers=blockers)

    @app.post('/v1/serving/{action}')
    async def serving_action(action: str,request: Request):
        authorize(request_principal(request),'config-apply',None)
        if action not in ('preview','activate','deactivate') or request.query_params:raise ApiFailure('INVALID_REQUEST')
        body=artifacts._json(await bounded_body(request,limit=32*1024*1024))
        supervisor=app.state.runtime_supervisor
        if action=='preview':return await asyncio.to_thread(worker_request,'/preview',request,body)
        if supervisor._provider_test_task:raise ApiFailure('SERVING_MODEL_TEST_BUSY')
        pending=(supervisor._llm_config or {}).get('serving_pending')
        if app.state.serving_pending or pending and pending['code'] is None:raise ApiFailure('CONFIG_BUSY')
        supervisor._serving_action=app.state.serving_pending=True
        accepted=False
        try:
            value=await asyncio.to_thread(worker_request,'/'+action,request,body)
            if action=='activate':
                if value.get('state')!='PREPARING':raise ApiFailure('SERVING_INTERNAL_ERROR')
                accepted=True
                return JSONResponse(value,status_code=202)
            return value
        finally:
            app.state.serving_pending=False
            if not accepted:supervisor._serving_action=False

    @app.post('/v1/serving/trial/{project_id}/{run_id}')
    async def trial_graph(project_id: int,run_id: str,request: Request):
        from copy import deepcopy
        import re
        from .runtime import RequestRuntime,RuntimeSettings,_new_embedding,initialize_runtime,REQUEST_SECONDS
        authorize(request_principal(request),'inspect',None)
        if (request.query_params or not 1<=project_id<=2147483647
                or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',run_id)):
            raise ApiFailure('INVALID_REQUEST')
        body=artifacts._json(await bounded_body(request))
        artifacts._keys(body,('message','top_k','expand'))
        contract.retrieval_options(dict(top_k=body['top_k'],expand=body['expand']),limit=10)
        if not contract._text(body['message']) or not body['message'].strip() or contract.utf16_units(body['message'])>4000:
            raise ApiFailure('INVALID_REQUEST')
        supervisor=app.state.runtime_supervisor
        if supervisor._serving_action or supervisor._provider_test_task:raise ApiFailure('CONFIG_BUSY')
        deadline=time.monotonic()+REQUEST_SECONDS
        async def operation():
            runtime=None
            try:
                catalog=await asyncio.to_thread(worker_request,'',request)
                rows=[r for r in catalog['runs'] if r['project_id']==project_id and r['run_id']==run_id]
                if len(rows)!=1:raise ApiFailure('SCOPE_DENIED')
                model=deepcopy(supervisor._llm_config or {})
                embedding=model.get('embedding');tested=model.get('tested',{}).get('embedding')
                if not embedding or not tested or tested['status']!='PASS':raise ApiFailure('NOT_READY')
                if (embedding['base_url'].rstrip('/')+'|'+embedding['model']!=rows[0]['model_identity']
                        or tested['dimension']!=rows[0]['dimension']):raise ApiFailure('RELEASE_MISMATCH')
                candidate=RuntimeSettings(secrets=settings.secrets,production=True,dimension=rows[0]['dimension'],
                    embedding_url=embedding['base_url'],embedding_model=embedding['model'],embedding_key=embedding['api_key'])
                initialize_runtime()
                runtime=RequestRuntime(None,None,None,deadline,supervisor._budget,body['message'],None,capability='retrieve')
                runtime.budget.transport_seconds=REQUEST_SECONDS
                runtime.request_id=getattr(request.state,'request_id',None)
                embed=await asyncio.to_thread(_new_embedding,candidate,runtime)
                vector=await asyncio.to_thread(embed,body['message'])
                result=await asyncio.to_thread(worker_request,'/trial',request,dict(project_id=project_id,run_id=run_id,
                    model_identity=rows[0]['model_identity'],vector=vector,top_k=body['top_k'],expand=body['expand']))
                runtime.budget.response_remaining()
                return Response(contract.encode_retrieve(result),media_type='application/json',headers={'Cache-Control':'no-store'})
            finally:
                if runtime is not None:await runtime.close()
        return await supervisor.supervise(operation,deadline)

    @app.get('/v1/config')
    async def configuration(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params or request.headers.get('transfer-encoding') or request.headers.get('content-length', '0') != '0':
            raise ApiFailure('INVALID_REQUEST')
        from .inspection import validate_config
        snapshot = app.state.config_snapshot
        project = dict(snapshot['project'])
        if (type(app.state.serving_release) is artifacts.ServingRelease
                and app.state.serving_release.release_id == project['release_id']):
            project['release_state'] = 'LOADED'
        return validate_config(dict(snapshot, project=project, solver=app.state.solver_defaults))

    @app.get('/v1/config/retrieval')
    async def chat_retrieval_configuration(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params or request.headers.get('transfer-encoding') or request.headers.get('content-length', '0') != '0':
            raise ApiFailure('INVALID_REQUEST')
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if supervisor is None:
            raise ApiFailure('NOT_READY')
        return supervisor.chat_config_view()

    @app.get('/v1/config/models')
    async def llm_configuration(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params or request.headers.get('transfer-encoding') or request.headers.get('content-length', '0') != '0':
            raise ApiFailure('INVALID_REQUEST')
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if supervisor is None:
            raise ApiFailure('NOT_READY')
        return supervisor.llm_config_view()

    @app.post('/v1/config/models')
    async def save_llm_configuration(request: Request):
        authorize(request_principal(request), 'credentials-write', None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        change = contract.LLMCredentialsChange.from_json(await bounded_body(request))
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if supervisor is None:
            raise ApiFailure('NOT_READY')
        return supervisor.save_llm_config(change)

    @app.post('/v1/config/models/{role}/{action}')
    async def model_action(request: Request, role: str, action: str):
        if role not in ('chat', 'embedding') or action not in ('test', 'apply') or request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        principal = request_principal(request)
        authorize(principal, 'provider-test' if action == 'test' else 'config-apply', None)
        change = contract.ChatConfigChange.from_json(await bounded_body(request))
        if change.values is not None:
            raise ApiFailure('INVALID_REQUEST')
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if supervisor is None:
            raise ApiFailure('NOT_READY')
        if action == 'test':
            return await supervisor.test_llm_config(role, change.revision, app.state.provider_test_policy)
        app.state.runtime_settings = supervisor.apply_llm_config(role, change.revision,
            app.state.runtime_settings, app.state.serving_release, app.state.provider_test_policy)
        return supervisor.llm_config_view()

    @app.post('/v1/config/retrieval/{action}')
    async def change_chat_retrieval(request: Request, action: str):
        authorize(request_principal(request), 'inspect', None)
        # A read-only inspection credential alone cannot change runtime defaults.
        tokens = request.headers.getlist('x-kag-config-query-authorization')
        if len(tokens) > 1:
            raise ApiFailure('AUTH_INVALID')
        authorize(authenticate(tokens[0] if tokens else None, settings.secrets), 'query', None)
        if request.query_params or action not in ('save', 'apply', 'restore'):
            raise ApiFailure('INVALID_REQUEST')
        change = contract.ChatConfigChange.from_json(await bounded_body(request))
        supervisor = getattr(app.state, 'runtime_supervisor', None)
        if supervisor is None:
            raise ApiFailure('NOT_READY')
        return supervisor.change_chat_config(action, change)

    @app.get('/v1/pipeline/status')
    async def pipeline_status(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        from .inspection import pipeline_view
        return pipeline_view(getattr(app.state, 'runtime_supervisor', None))

    @app.get('/v1/benchmark/datasets')
    async def benchmark_datasets(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        from .inspection import dataset_catalog
        return await asyncio.to_thread(dataset_catalog, app.state.evaluation_root)

    @app.post('/v1/benchmark/runs')
    async def start_benchmark(request: Request):
        authorize(request_principal(request),'benchmark-write',None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        raw=await bounded_body(request)
        try:
            body=artifacts._json(raw)
        except (artifacts.ArtifactFailure,ValueError,UnicodeError):
            raise ApiFailure('INVALID_JSON') from None
        contract._object(body,('dataset_id','project_id','run_id','mode','limit'))
        value=await asyncio.to_thread(worker_request,'',request,body,benchmark=True)
        return JSONResponse(value,status_code=202,headers={'Cache-Control':'no-store'})

    @app.get('/v1/benchmark/runs/{job_id}')
    async def benchmark_status(job_id: str,request: Request):
        authorize(request_principal(request),'inspect',None)
        if request.query_params or not re.fullmatch('[0-9a-f]{32}',job_id) or request.headers.get('transfer-encoding') or request.headers.get('content-length','0')!='0':
            raise ApiFailure('INVALID_REQUEST')
        return await asyncio.to_thread(worker_request,'/'+job_id,request,benchmark=True)

    @app.post('/v1/benchmark/runs/{job_id}/stop')
    async def stop_benchmark(job_id: str,request: Request):
        authorize(request_principal(request),'benchmark-write',None)
        if request.query_params or not re.fullmatch('[0-9a-f]{32}',job_id) or request.headers.get('transfer-encoding') or request.headers.get('content-length','0')!='0':
            raise ApiFailure('INVALID_REQUEST')
        return await asyncio.to_thread(worker_request,'/'+job_id+'/stop',request,benchmark=True,stop=True)

    def benchmark_root():
        root = app.state.evaluation_root
        if root is None:
            raise ApiFailure('NOT_READY')
        root = Path(root)
        if not root.is_absolute() or root.is_symlink() or not root.is_dir():
            raise ApiFailure('NOT_READY')
        return root

    template_cache = []

    @app.get('/v1/benchmark/template')
    async def benchmark_template(request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        if not template_cache:
            from kag.evaluation.dataset import dataset_from_records, strict_json
            from kag.evaluation.models import ValidationError
            try:
                raw = (Path(__file__).with_name('benchmark_template.json')).read_bytes()
                records = [record.to_dict() for record in dataset_from_records(strict_json(raw.decode('utf-8'))).records]
            except (OSError, ValueError, UnicodeError, ValidationError, RecursionError):
                raise ApiFailure('NOT_READY') from None
            template_cache.append(records)
        return JSONResponse(template_cache[0], headers={'Content-Disposition':'attachment; filename="benchmark-template.json"'})

    benchmark_write_lock = asyncio.Lock()

    @app.post('/v1/benchmark/datasets')
    async def import_benchmark(request: Request):
        authorize(request_principal(request), 'benchmark-write', None)
        root = benchmark_root()
        names = request.query_params.getlist('name')
        if (set(request.query_params) != {'name'} or len(names) != 1
                or not re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', names[0]) or '..' in names[0] or names[0] == '.'):
            raise ApiFailure('INVALID_REQUEST')
        from kag.evaluation.dataset import strict_json, dataset_from_records
        from kag.evaluation.models import ValidationError
        try:
            values = strict_json((await bounded_body(request, limit=8*1024*1024)).decode('utf-8'))
        except (ValueError, UnicodeError, ValidationError, RecursionError):
            raise ApiFailure('INVALID_JSON') from None
        if type(values) is not list:
            return JSONResponse([dict(index=0, field='', code='ARRAY_REQUIRED', message='Cần một JSON array.')], status_code=422)
        if len(values) > 512:
            raise ApiFailure('REQUEST_TOO_LARGE')
        try:
            validated = dataset_from_records(values)
        except ValidationError as failure:
            issues = [dict(index=issue.line-1, field=issue.field, code=issue.code,
                message=f'{issue.code}: {issue.field}') for issue in failure.issues]
            return Response(json.dumps(issues, ensure_ascii=True), media_type='application/json', status_code=422)
        raw = validated.canonical_bytes
        from .inspection import LIMIT_BYTES
        if len(raw) > LIMIT_BYTES:
            raise ApiFailure('REQUEST_TOO_LARGE')
        target = root/names[0]

        def store():
            try:
                target.mkdir()
            except FileExistsError:
                return 409
            temporary = None
            try:
                from .inspection import _files
                if len(_files(root)) >= 20:
                    target.rmdir()
                    return 413
                with tempfile.NamedTemporaryFile(dir=target, delete=False) as stream:
                    temporary = Path(stream.name)
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, target/'eval_questions.jsonl')
            except (OSError, OverflowError):
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
                target.rmdir()
                raise
            return 201

        try:
            async with benchmark_write_lock:
                status = await asyncio.to_thread(store)
        except OverflowError:
            raise ApiFailure('REQUEST_TOO_LARGE') from None
        except OSError:
            raise ApiFailure('NOT_READY') from None
        if status == 409:
            return JSONResponse({'message':'Tên bộ câu hỏi đã tồn tại.'}, status_code=409)
        if status == 413:
            raise ApiFailure('REQUEST_TOO_LARGE')
        from collections import Counter
        return JSONResponse(dict(id=f'{names[0]}/eval_questions.jsonl', record_count=len(validated.records),
            category_counts=dict(Counter(record.category for record in validated.records))), status_code=201)

    @app.get('/v1/benchmark/datasets/{dataset_id:path}/export')
    async def export_benchmark(dataset_id: str, request: Request):
        authorize(request_principal(request), 'inspect', None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        root = benchmark_root()
        parts = dataset_id.split('/')
        if (len(parts) > 2 or any(not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', part)
                or '..' in part or part == '.' for part in parts)
                or len(parts) == 2 and parts[1] != 'eval_questions.jsonl'):
            raise ApiFailure('INVALID_REQUEST')
        path = root.joinpath(*parts)
        if path.is_dir():
            path = path/'eval_questions.jsonl'
        if (any(root.joinpath(*path.relative_to(root).parts[:i]).is_symlink()
                for i in range(1, len(path.relative_to(root).parts)+1)) or not path.is_file()):
            return JSONResponse({'message':'Không tìm thấy bộ câu hỏi.'}, status_code=404)
        from kag.evaluation.dataset import strict_json

        def read_records():
            with path.open('rb') as stream:
                raw = stream.read(16*1024*1024+1)
            if len(raw) > 16*1024*1024:
                raise ApiFailure('RESULT_LIMIT_EXCEEDED')
            return [strict_json(line) for line in raw.decode('utf-8').splitlines() if line.strip()]

        try:
            records = await asyncio.to_thread(read_records)
        except (OSError, ValueError, UnicodeError, RecursionError):
            raise ApiFailure('NOT_READY') from None
        filename = parts[0].removesuffix('.jsonl') if len(parts) == 1 and parts[0].endswith('.jsonl') else parts[0]
        return JSONResponse(records, headers={'Content-Disposition':f'attachment; filename="{filename}.json"'})

    @app.get('/v1/graph/release')
    async def graph_release(request: Request):
        principal = request_principal(request)
        authorize(principal,'query' if 'query' in principal.scopes else 'inspect',None)
        if request.query_params:
            raise ApiFailure('INVALID_REQUEST')
        release = app.state.serving_release
        if type(release) is not artifacts.ServingRelease:
            raise ApiFailure('RELEASE_UNAVAILABLE')
        try:
            await asyncio.to_thread(artifacts._unchanged,release)
        except Exception:
            raise ApiFailure('RELEASE_UNAVAILABLE') from None
        return artifacts.release_view(release)

    if enable_sample_routes:
        @app.get('/v1/operations/sample')
        async def sample_inspection(request: Request):
            authorize(request_principal(request),'inspect',None)
            if request.query_params:raise ApiFailure('INVALID_REQUEST')
            release,settings=app.state.serving_release,app.state.runtime_settings
            supervisor=getattr(app.state,'runtime_supervisor',None)
            if type(release) is not artifacts.ServingRelease or settings is None or supervisor is None:
                raise ApiFailure('NOT_READY')
            value=await supervisor.sample_inspect(request,settings,release)
            sample_guard(request,release,settings)
            request.state.authority_guard=lambda:sample_guard(request,release,settings)
            raw=artifacts.canonical_json(value).encode('utf-8')
            if len(raw)>245760:raise ApiFailure('RESULT_LIMIT_EXCEEDED')
            return Response(raw,media_type='application/json',headers={'X-KAG-Release-ID':release.release_id})

    async def delegated_operation(request, work):
        from .runtime import RuntimeFailure
        watching = True

        async def disconnected():
            while watching:
                if hasattr(request.state,'delegated_user_id') and await request.is_disconnected():
                    return True
                await asyncio.sleep(.02)

        operation, watcher = asyncio.create_task(work), asyncio.create_task(disconnected())
        try:
            done,_ = await asyncio.wait({operation,watcher},return_when=asyncio.FIRST_COMPLETED)
            if watcher in done and watcher.result():
                raise asyncio.CancelledError
            return operation.result()
        except RuntimeFailure as exc:
            raise ApiFailure(exc.code) from None
        finally:
            watching = False
            for task in (operation,watcher):
                if not task.done():
                    task.cancel()
            await asyncio.gather(operation,watcher,return_exceptions=True)

    async def verified_query(request: Request):
        from . import runtime as core
        release, settings = app.state.serving_release, app.state.runtime_settings
        supervisor = getattr(app.state,'runtime_supervisor',None)
        if (type(release) is not artifacts.ServingRelease or settings is None or supervisor is None):
            await admit_request(request,'query')
            if request.query_params:
                raise ApiFailure('INVALID_REQUEST')
            raise ApiFailure('RELEASE_UNAVAILABLE' if type(release) is not artifacts.ServingRelease else 'NOT_READY')
        if settings.secrets != app.state.http_settings.secrets:
            await admit_request(request,'query')
            raise ApiFailure('NOT_READY')

        def query_headers(as_of):
            source_header=('X-KAG-Source-Snapshot-ID',settings.source_snapshot_id) if artifacts.dataset_sources(release) else (
                'X-WebApp-Snapshot-ID',settings.webapp_snapshot_id)
            return {'X-KAG-Release-ID':release.release_id,source_header[0]:source_header[1],'X-KAG-As-Of':as_of.isoformat()}

        if request.url.path.endswith('/stream'):
            request.state.stream_pins = query_headers(core._today())

        async def finalize(instance, result, parsed):
            from kag.legal_prompts import chat_progress
            chat_progress('checks', 'running', 'Đang đối chiếu kết quả với bộ nguồn đang phục vụ.')
            def identity():
                instance.budget.response_remaining()
                if core._today() != instance.as_of:
                    raise ApiFailure('DATE_BOUNDARY_CHANGED')
                selected = app.state.serving_release
                if type(selected) is not artifacts.ServingRelease:
                    raise ApiFailure('RELEASE_UNAVAILABLE')
                if selected.schema_contract != release.schema_contract:
                    raise ApiFailure('SCHEMA_CONTRACT_MISMATCH')
                if selected.descriptor['source_snapshot_id'] != release.descriptor['source_snapshot_id']:
                    raise ApiFailure('SOURCE_SNAPSHOT_MISMATCH')
                if (selected.release_id != release.release_id or selected.descriptor_sha256 != release.descriptor_sha256
                        or app.state.runtime_settings != settings):
                    raise ApiFailure('RELEASE_MISMATCH')
                try:
                    raw,identity=artifacts.release_contract(release.schema_contract.namespace,production=release.release_kind=='PRODUCTION')
                    if identity!=release.schema_contract or raw!=release.contract_bytes:
                        raise ApiFailure('SCHEMA_CONTRACT_MISMATCH')
                    if artifacts._read(release.root,'release.json') != dict(release.artifacts)['release.json']:
                        raise ApiFailure('RELEASE_MISMATCH')
                    core._identity(request,settings,release,parsed,instance.as_of)
                except core.RuntimeFailure as exc:
                    raise ApiFailure(exc.code) from None
                except artifacts.ArtifactFailure as exc:
                    raise ApiFailure('RELEASE_UNAVAILABLE' if exc.state is artifacts.VerificationState.UNAVAILABLE
                                     else 'SOURCE_VALIDATION_FAILED') from None
                except OSError:
                    raise ApiFailure('RELEASE_UNAVAILABLE') from None
                instance.budget.response_remaining()

            def sources():
                identity()
                try:
                    verified = artifacts.verify_native_sources(result,release,instance.reader,
                        instance.as_of,settings.webapp_snapshot_id,question=parsed.message)
                except artifacts.ArtifactFailure as exc:
                    identity()
                    if exc.state is artifacts.VerificationState.UNAVAILABLE:
                        raise ApiFailure('BACKEND_UNAVAILABLE') from None
                    raise ApiFailure(exc.code if exc.code == 'INVALID_NATIVE_RESULT' else 'SOURCE_VALIDATION_FAILED') from None
                if (verified.state is not artifacts.VerificationState.VERIFIED
                        or verified.publication_state is not artifacts.VerificationState.VERIFIED
                        or (verified.release_id,verified.source_snapshot_id,verified.schema_contract,
                            verified.release_descriptor_sha256,verified.as_of,verified.webapp_snapshot_id)
                        != (release.release_id,settings.source_snapshot_id,release.schema_contract,
                            release.descriptor_sha256,instance.as_of,settings.webapp_snapshot_id)):
                    raise ApiFailure('SOURCE_VALIDATION_FAILED')
                identity()
                return verified

            def verified_bytes():
                verified = sources()
                payload = contract.project_v1(result,verified,namespace=release.schema_contract.namespace)
                try:
                    raw = contract.encode_v1(payload)
                except ApiFailure as exc:
                    if exc.code == 'V1_RESULT_UNREPRESENTABLE':
                        raise ApiFailure('RESULT_LIMIT_EXCEEDED') from None
                    raise
                if sources() != verified:
                    raise ApiFailure('SOURCE_VALIDATION_FAILED')
                request.state.authority_guard = identity
                return raw, query_headers(instance.as_of),instance.as_of
            checked = await asyncio.to_thread(verified_bytes)
            count = len(result.citations)
            chat_progress('checks', 'completed', f'Đã đối chiếu {count} trích dẫn với nguồn.' if count
                          else 'Đã kiểm tra kết quả không kèm trích dẫn.')
            return checked

        raw,headers,as_of = await delegated_operation(request,supervisor.query(request,settings,release,
            finalize=finalize,factory=app.state.runtime_factory))
        if core._today() != as_of:
            raise ApiFailure('DATE_BOUNDARY_CHANGED')
        if hasattr(request.state, 'stream_pins') and request.state.stream_pins != headers:
            raise ApiFailure('RELEASE_MISMATCH')
        if time.monotonic() >= request.state.request_deadline:
            raise ApiFailure('QUERY_TIMEOUT')
        request.state.query_verified, request.state.query_as_of = True, as_of
        return Response(raw,media_type='application/json',headers=headers)

    @app.post('/v1/query')
    async def query(request: Request):
        return await verified_query(request)

    @app.post('/v1/query/stream')
    async def query_stream(request: Request):
        return _QueryStream(request, verified_query)

    async def run_chat_context(request: Request):
        release, settings = app.state.serving_release, app.state.runtime_settings
        supervisor = getattr(app.state,'runtime_supervisor',None)
        if (type(release) is not artifacts.ServingRelease or settings is None or supervisor is None
                or settings.secrets != app.state.http_settings.secrets):
            await admit_request(request,'query',contract.ChatContextRequest)
            raise ApiFailure('NOT_READY')
        return await delegated_operation(request,supervisor.chat_context(request,settings,release))

    @app.post('/v1/chat/context')
    async def chat_context(request: Request):
        value = await run_chat_context(request)
        return JSONResponse(value,headers={'Cache-Control':'no-store'})

    @app.post('/v1/chat/context/stream')
    async def chat_context_stream(request: Request):
        return _ContextStream(request, run_chat_context)

    if enable_sample_routes:
        @app.post('/v1/retrieve/vector')
        async def sample_vector(request: Request):
            release, runtime_settings = app.state.serving_release, app.state.runtime_settings
            supervisor = getattr(app.state,'runtime_supervisor',None)
            if type(release) is not artifacts.ServingRelease or runtime_settings is None or supervisor is None:
                await admit_request(request,'inspect',contract.SampleVectorRequest)
                raise ApiFailure('NOT_READY')

            async def finalize(instance,result,parsed):
                def verified():
                    sample_guard(request,release,runtime_settings)
                    _verify_retrieve_items(result,release,instance.reader)
                    raw = contract.encode_retrieve({'contract_version':'h1-sample-vector-1.0',
                        'request_id':request.state.request_id,'release_id':release.release_id,'release_kind':'SAMPLE',
                        'source_snapshot_id':runtime_settings.source_snapshot_id,
                        'schema_contract':asdict(release.schema_contract),'evidence_id':parsed.evidence_id,
                        'production_write':'blocked','items':result})
                    sample_guard(request,release,runtime_settings)
                    request.state.authority_guard = lambda:sample_guard(request,release,runtime_settings)
                    return raw
                return await asyncio.to_thread(verified)

            operation = asyncio.create_task(supervisor.sample_vector(request,runtime_settings,release,finalize=finalize))
            async def disconnected():
                while not operation.done():
                    if getattr(request,'_stream_consumed',False) and await request.is_disconnected():
                        return True
                    await asyncio.sleep(.02)
                return False
            watcher = asyncio.create_task(disconnected())
            try:
                done,_ = await asyncio.wait({operation,watcher},return_when=asyncio.FIRST_COMPLETED)
                if watcher in done and watcher.result():
                    raise asyncio.CancelledError
                raw = await operation
                request.state.retrieve_verified = True
                return Response(raw,media_type='application/json',headers={'X-KAG-Release-ID':release.release_id})
            finally:
                if not operation.done():
                    operation.cancel()
                watcher.cancel()
                await asyncio.gather(operation,watcher,return_exceptions=True)

        @app.post('/v1/retrieve')
        async def retrieve(request: Request):
            from . import runtime as core
            release, settings = app.state.serving_release, app.state.runtime_settings
            supervisor = getattr(app.state,'runtime_supervisor',None)
            if type(release) is not artifacts.ServingRelease or settings is None or supervisor is None:
                await admit_request(request,'inspect',contract.RetrieveRequest)
                if request.query_params:
                    raise ApiFailure('INVALID_REQUEST')
                raise ApiFailure('RELEASE_UNAVAILABLE' if type(release) is not artifacts.ServingRelease else 'NOT_READY')
            if settings.secrets != app.state.http_settings.secrets:
                await admit_request(request,'inspect',contract.RetrieveRequest)
                raise ApiFailure('NOT_READY')

            async def finalize(instance, result, parsed):
                def identity():
                    instance.budget.response_remaining()
                    selected = app.state.serving_release
                    if type(selected) is not artifacts.ServingRelease:
                        raise ApiFailure('RELEASE_UNAVAILABLE')
                    if selected.schema_contract != release.schema_contract:
                        raise ApiFailure('SCHEMA_CONTRACT_MISMATCH')
                    if selected.descriptor['source_snapshot_id'] != release.descriptor['source_snapshot_id']:
                        raise ApiFailure('SOURCE_SNAPSHOT_MISMATCH')
                    if (selected.release_id != release.release_id or selected.descriptor_sha256 != release.descriptor_sha256
                            or app.state.runtime_settings != settings or app.state.http_settings.secrets != settings.secrets):
                        raise ApiFailure('RELEASE_MISMATCH')
                    try:
                        if artifacts._read(release.root,'release.json') != dict(release.artifacts)['release.json']:
                            raise ApiFailure('RELEASE_MISMATCH')
                        core._identity(request,settings,release,parsed,capability='retrieve')
                    except core.RuntimeFailure as exc:
                        raise ApiFailure(exc.code) from None
                    except artifacts.ArtifactFailure as exc:
                        raise ApiFailure('BACKEND_UNAVAILABLE' if exc.state is artifacts.VerificationState.UNAVAILABLE
                                         else 'SOURCE_VALIDATION_FAILED') from None
                    instance.budget.response_remaining()

                def sources():
                    identity()
                    try:
                        artifacts._backend(instance.reader,release)
                        _verify_retrieve_items(result,release,instance.reader)
                        keys={(item['entity_type'],item['entity_id']) for item in result}
                        records=[r for r in release.records if (r.entity_type,r.entity_id) in keys] if settings.production else release.records
                        artifacts._readback(instance.reader,records,artifacts._json(release.contract_bytes))
                        artifacts._backend(instance.reader,release)
                    except artifacts.ArtifactFailure as exc:
                        raise ApiFailure('BACKEND_UNAVAILABLE' if exc.state is artifacts.VerificationState.UNAVAILABLE
                                         else 'SOURCE_VALIDATION_FAILED') from None
                    identity()

                def verified_bytes():
                    sources()
                    payload = {'contract_version':'h1-read-v1.1','request_id':request.state.request_id,
                        'release_id':release.release_id,'source_snapshot_id':settings.source_snapshot_id,
                        'schema_contract':asdict(release.schema_contract),'items':result}
                    raw = contract.encode_retrieve(payload)
                    sources()
                    request.state.authority_guard = identity
                    return raw
                return await asyncio.to_thread(verified_bytes)

            watching = True
            async def disconnected():
                while watching:
                    if getattr(request,'_stream_consumed',False) and await request.is_disconnected():
                        return True
                    await asyncio.sleep(.02)
            operation = asyncio.create_task(supervisor.retrieve(request,settings,release,
                finalize=finalize,factory=app.state.runtime_factory))
            watcher = asyncio.create_task(disconnected())
            try:
                done,_ = await asyncio.wait({operation,watcher},return_when=asyncio.FIRST_COMPLETED)
                if watcher in done and watcher.result():
                    raise asyncio.CancelledError
                raw = operation.result()
                if time.monotonic() >= request.state.request_deadline:
                    raise ApiFailure('QUERY_TIMEOUT')
                request.state.retrieve_verified = True
                return Response(raw,media_type='application/json',headers={'X-KAG-Release-ID':release.release_id})
            except core.RuntimeFailure as exc:
                raise ApiFailure(exc.code) from None
            finally:
                watching = False
                for task in (operation,watcher):
                    if not task.done():
                        task.cancel()
                await asyncio.gather(operation,watcher,return_exceptions=True)

    return app
