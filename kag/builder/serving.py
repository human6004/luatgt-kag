"""Publish verified Builder runs and protect the selected physical database."""
from contextlib import closing
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3

from kag.http_api import artifacts as a
from kag.http_api.contract import ApiFailure
from kag.http_api.security import ServiceSecrets
from kag.run_state import GraphLock, RunBlocked, validate_run_directory

_READ_RELEASE = None


def validate_selection(value):
    a._keys(value,('release_id','project_id','project_name','database','database_id','namespace','run_id','preview_id'))
    for field in ('release_id','run_id'):
        if not isinstance(value[field],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',value[field]): a._invalid()
    for field in ('project_name','database_id'): a._identity(value[field])
    if (type(value['project_id']) is not int or not 1<=value['project_id']<=2147483647
            or not re.fullmatch(r'[a-z][a-z0-9.-]{0,62}',value['database'])
            or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}',value['namespace'])
            or not re.fullmatch('[0-9a-f]{64}',value['preview_id'])): a._invalid()
    return value


def model_store():
    from kag.http_api.runtime import RuntimeSupervisor
    store=RuntimeSupervisor();store.load_llm_config(ServiceSecrets(),read_only=True)
    if store._llm_error: raise ApiFailure(store._llm_error)
    return store


def active_selection():
    from kag.http_api.runtime import LLM_CONFIG_PATH
    if not LLM_CONFIG_PATH.exists() and not LLM_CONFIG_PATH.is_symlink():return None
    state=model_store()._llm_config
    return deepcopy(state.get('serving')) if state else None


def release_root(release_id):
    if not isinstance(release_id,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',release_id): a._invalid()
    root=Path(os.environ.get('KAG_BUILDER_STATE_DIR','/builder-state'))/'releases'
    if not root.is_absolute() or any(p.is_symlink() for p in (root,*root.parents)): a._invalid()
    return root/release_id


def validate_active_release(release, *, selected=None):
    if selected is None:selected=active_selection()
    if (type(release) is not a.ServingRelease or release.release_kind!='PRODUCTION' or selected is None
            or selected['release_id']!=release.release_id or selected['database_id']!=release.descriptor['database_id']
            or selected['database']!=release.descriptor['database'] or selected['namespace']!=release.schema_contract.namespace
            or str(selected['project_id'])!=release.backend['project_id']): a._invalid()
    return selected


def protect_active(reader,physical):
    try:
        from kag.http_api.runtime import LLM_CONFIG_PATH
        if not LLM_CONFIG_PATH.exists() and not LLM_CONFIG_PATH.is_symlink():return
        models=model_store()._llm_config or {}
        pending=models.get('serving_pending')
        for selected in (models.get('serving'),pending['selected'] if pending and pending['code'] is None else None):
            if selected and (selected['database_id']==physical
                    or reader.protected_database_identity(selected['database'])==physical):raise RunBlocked('SCOPE')
    except RunBlocked: raise
    except Exception: raise RunBlocked('SCOPE') from None


def deactivate(change,token):
    """Unselect only the owned physical target; clearing takes its own lock later."""
    from kag.builder.structure import target_state, clear_permissions, clear_runs
    from kag.run_state import graph_lock_status
    a._keys(change,('project_id','database_id'))
    if type(change['project_id']) is not int or not 1<=change['project_id']<=2147483647:a._invalid()
    a._identity(change['database_id'])
    with target_state(change['project_id'],token,for_write=False) as state:
        proof=state['proof'];target=state['target']
        if proof.physical_database_id!=change['database_id']:raise ApiFailure('CONFIG_CONFLICT')
        clear_permissions(state,detached=False)
        clear_runs(proof.physical_database_id)
        lock=GraphLock(os.environ.get('KAG_BUILDER_LOCK_ROOT','/run/kag-locks'),proof.physical_database_id,
            dict(scope='PRODUCTION',project_id=target['project_id'],namespace=target['namespace'],database=target['database']),
            backend_proof=proof,backend_session=state['identity'])
        if graph_lock_status(lock.path)['state']!='FREE':raise RunBlocked('LOCK')
        store=model_store();models=store._llm_config;selected=(models or {}).get('serving')
        pending=(models or {}).get('serving_pending')
        if pending and pending['code'] is None:raise ApiFailure('CONFIG_BUSY')
        if selected and (selected['database_id']==proof.physical_database_id
                or state['reader'].protected_database_identity(selected['database'])==proof.physical_database_id):
            updated=deepcopy(models);updated['revision']+=1;updated['serving']=None
            state['identity'].validate(proof)
            store._persist_llm(updated)
    return dict(project_id=change['project_id'],database_id=change['database_id'],status='INACTIVE')


def chat_blockers(release):
    if a.dataset_sources(release):
        return [] if release.records else ['SOURCE_MISSING']
    publication=release.publication
    if publication is None:return ['SOURCE_MISSING']
    source=dict(as_of=publication['as_of'],documents=[dict(row) for row in publication['documents']],
                units=[dict(row) for row in publication['units']])
    return a.bind_publication(source,dict(schema_contract=dict(release.descriptor['schema_contract']),
        source_snapshot_id=release.descriptor['source_snapshot_id']),release.records)[1]


def _record(path):
    receipt=a._json(a._read(path,'receipt.json'))
    identity=receipt['identity']
    if (path/'ledger.sqlite3').is_symlink() or not (path/'ledger.sqlite3').is_file(): a._invalid()
    with closing(sqlite3.connect((path/'ledger.sqlite3').as_uri()+'?mode=ro',uri=True)) as db:
        db.execute('BEGIN')
        meta={key:json.loads(value) for key,value in db.execute("SELECT key,value FROM run_meta WHERE key IN ('identity','status','disposition')")}
        stages={key:json.loads(value) for key,value in db.execute('SELECT stage,result FROM run_stages')}
    if ('disposition' in meta or meta['identity']!=identity or stages!=receipt['stages']
            or meta['status']['state']!='PASS' or meta['status']['stage']!='release'
            or identity['scope']!='PRODUCTION' or identity['write_mode']!='WRITE'
            or identity['run_id']!=path.name or stages['release']['fingerprint']!=stages['verify']['fingerprint']): a._invalid()
    return receipt


def runs(token):
    from kag.builder.projects import read_projects
    catalog=read_projects(token)
    if catalog['state'] not in ('AVAILABLE','EMPTY'):raise ApiFailure(
        {'DELEGATION_DENIED':'DELEGATION_DENIED','UNAVAILABLE':'OPENSPG_UNAVAILABLE',
         'NOT_CONFIGURED':'OPENSPG_UNAVAILABLE'}.get(catalog['state'],'SCOPE_DENIED'))
    owned={row['project_id']:row for row in catalog['projects']}
    rows=[]
    root=Path(os.environ.get('KAG_BUILDER_RUN_ROOT','/builder-runs'))
    if root.exists():
        for directory in root.glob('revision-*/*'):
            if directory.is_symlink() or not directory.is_dir():continue
            try:
                path=validate_run_directory(directory.parent,directory.name)
                receipt=_record(path);identity=receipt['identity'];result=receipt['stages']['verify']
                project=owned.get(identity['project_id'])
                if not project or any(project[key]!=identity[key] for key in ('database','namespace')):continue
                rows.append(dict(run_id=path.name,project_id=project['project_id'],project_name=project['project_name'],
                    database=project['database'],namespace=project['namespace'],nodes=result['nodes']['total'],
                    edges=result['edges']['total'],vectors=result['vectors']['nonempty'],dimension=result['vectors']['dimension'],
                    model_identity=result['model_identity'],partial='selection' in identity['input_hashes']))
            except (OSError,ValueError,KeyError,TypeError,ApiFailure,sqlite3.Error):continue
    return rows


def _run_directory(run_id,project_id):
    root=Path(os.environ.get('KAG_BUILDER_RUN_ROOT','/builder-runs'))
    found=[]
    for revision in root.glob('revision-*'):
        path=validate_run_directory(revision,run_id)
        if path.is_dir():
            receipt=_record(path)
            if receipt['identity']['project_id']==project_id:found.append((path,receipt))
    if len(found)!=1:raise ApiFailure('GRAPH_RUN_UNAVAILABLE')
    return found[0]


def sources(project_id,run_id,token):
    """Source snapshot of an owned, verified run; live graph checks remain in preview."""
    from kag.builder.projects import selected_target
    from kag.builder.codec import decode_properties,canonical_json
    target=selected_target(project_id,token,for_write=False)
    path,receipt=_run_directory(run_id,project_id)
    identity=receipt['identity']
    if any(target[key]!=identity[key] for key in ('project_id','project_name','database','namespace','endpoints')):a._invalid()
    contract=a._json(a.release_contract(identity['namespace'],production=True)[0])
    records=dict(documents=[],units=[])
    try:
        with closing(sqlite3.connect((path/'ledger.sqlite3').as_uri()+'?mode=ro',uri=True)) as db:
            db.execute('BEGIN')
            plan=json.loads(db.execute("SELECT value FROM runner_plan WHERE key='receipt'").fetchone()[0])
            if (plan!=receipt['stages']['plan'] or plan['identity_hash']!=a._sha(canonical_json(
                    {key:value for key,value in identity.items() if key!='run_id'}).encode())):a._invalid()
            for kind in ('nodes','edges'):
                count,digest=0,hashlib.sha256()
                for ordinal,key,source_hash,payload in db.execute(
                        'SELECT ordinal,key,source_hash,payload FROM runner_sources WHERE kind=? ORDER BY ordinal',(kind,)):
                    spec=a._json(payload.encode())
                    expected_key=[spec['type'],spec['id']] if kind=='nodes' else spec['tuple']
                    if (ordinal!=count or canonical_json(spec)!=payload or a._json(key.encode())!=expected_key
                            or a._sha(payload.encode())!=source_hash):a._invalid()
                    digest.update((payload+'\n').encode());count+=1
                    if kind=='nodes':
                        local=spec['type'].removeprefix(identity['namespace']+'.')
                        if local not in contract['node_properties'] or spec['type']!=identity['namespace']+'.'+local:a._invalid()
                        values=decode_properties(dict(spec['properties'],id=spec['id'],name=spec['name']),contract['node_properties'][local])
                        if local in ('LegalDocument','LegalUnit'):
                            values['doc_id' if local=='LegalDocument' else 'unit_id']=spec['id']
                            records['documents' if local=='LegalDocument' else 'units'].append(values)
                if count!=plan[kind] or digest.hexdigest()!=plan[kind+'_hash']:a._invalid()
        selected=active_selection();publication=None
        if selected and selected['project_id']==project_id and selected['run_id']==run_id:
            release=a.load_release(release_root(selected['release_id']),selected['release_id'])
            validate_active_release(release)
            if release.descriptor['database_id']!=identity['database_id']:a._invalid()
            publication=dict(release_id=release.release_id,documents=[],units=[])
            if release.publication:
                publication.update(documents=[dict(row) for row in release.publication['documents']],
                    units=[dict(row) for row in release.publication['units']])
        if _record(path)!=receipt or selected_target(project_id,token,for_write=False)!=target:a._invalid()
        return dict(contract_version='builder-sources-v1',target={key:target[key] for key in
            ('project_id','project_name','database','namespace')},run_id=run_id,
            partial='selection' in identity['input_hashes'],**records,release=publication)
    except (sqlite3.DatabaseError,KeyError,TypeError,ValueError):a._invalid()


def prepare(change,token,*,activate=False,on_embedding_check=None):
    """Bind the verified run and configured models under the existing physical GraphLock."""
    from datetime import datetime, timezone
    from kag.builder.projects import selected_target
    from kag.builder.structure import target_state
    from kag.http_api.provider_budget import test_provider
    from kag.http_api.server import provider_test_policy
    a._keys(change,('project_id','run_id',*(('preview_id',) if activate and 'preview_id' in change else ())))
    if type(change['project_id']) is not int or not 1<=change['project_id']<=2147483647: a._invalid()
    target=selected_target(change['project_id'],token,for_write=False)
    path,receipt=_run_directory(change['run_id'],change['project_id'])
    identity=receipt['identity']
    store=model_store();models=store._llm_config
    if not models or not models['embedding']:raise ApiFailure('EMBEDDING_MODEL_REQUIRED')
    pending=models.get('serving_pending')
    if pending and pending['code'] is None:raise ApiFailure('CONFIG_BUSY')
    embedding=models['embedding'];test=models['tested']['embedding']
    if embedding['model']!=identity['model_identity'].rsplit('|',1)[-1]:
        raise ApiFailure('RELEASE_MISMATCH')
    if not test or test['status']!='PASS':
        active=models['active']['embedding']
        if active and active['config']==embedding:
            test={**active['test'],'revision':models['role_revisions']['embedding']}
        else:
            if on_embedding_check:on_embedding_check()
            test=test_provider(embedding,'embedding',provider_test_policy())
            if test['status']!='PASS':raise ApiFailure('EMBEDDING_'+test['code'])
            test.update(revision=models['role_revisions']['embedding'],
                        tested_at=datetime.now(timezone.utc).replace(microsecond=0).isoformat())
    if test['dimension']!=identity['dimension']:raise ApiFailure('EMBEDDING_VECTOR_SIZE_MISMATCH')
    with target_state(change['project_id'],token,for_write=False,read_target=target) as state:
        proof=state['proof']
        if (proof.physical_database_id!=identity['database_id'] or any(target[k]!=identity[k]
                for k in ('project_id','project_name','database','namespace','endpoints'))):
            raise ApiFailure('GRAPH_IDENTITY_MISMATCH')
        lock=GraphLock(os.environ.get('KAG_BUILDER_LOCK_ROOT','/run/kag-locks'),proof.physical_database_id,
            dict(run_id='publish-'+path.name,scope='PRODUCTION',**{k:target[k] for k in ('project_id','namespace','database')}),
            backend_proof=proof,backend_session=state['identity'])
        lock.acquire()
        try:
            source_id='source-'+identity['c3']['plan_sha256']
            revision=models['revision'];previous=models.get('serving')
            source_hash='dataset-snapshot-v1'
            release_id='builder-'+a._sha(a.canonical_json([identity['run_id'],receipt['stages']['verify']['fingerprint'],source_hash]).encode())
            root=release_root(release_id)
            counts=state['reader']._query('structure_counts')[0]
            verified=receipt['stages']['verify']
            expected=dict(nodes=verified['nodes']['total'],edges=verified['edges']['total'],vectors=verified['vectors']['nonempty'])
            if counts!={key:expected[key] for key in ('nodes','edges')}:raise ApiFailure('GRAPH_CHANGED')
            release=None
            if root.exists():
                release=_READ_RELEASE if _READ_RELEASE is not None and _READ_RELEASE.root==root else a.load_release(root,release_id)
                a._unchanged(release);a._backend(state['reader'],release)
                descriptor=release.descriptor
                if (release.release_kind!='PRODUCTION' or descriptor['graph_fingerprint']!=verified['fingerprint']
                        or any(descriptor[key]!=identity[key] for key in ('run_id','model_identity','dimension','database_id','database','namespace'))):a._invalid()
            _,schema_identity=a.release_contract(identity['namespace'],production=True)
            blockers=chat_blockers(release) if release else []
            proposal=dict(release_id=release_id,schema_contract=schema_identity.__dict__,source_snapshot_id=source_id,
                graph_fingerprint=verified['fingerprint'],database_id=proof.physical_database_id,
                server_id=identity['backend_identity']['runtime_identity'][0],database=target['database'],namespace=target['namespace'],
                counts=expected,model_identity=identity['model_identity'],dimension=identity['dimension'],run_id=path.name,
                partial='selection' in identity['input_hashes'],source_mode='dataset-snapshot-v1',chat_blockers=blockers)
            chat=models['chat']
            proposal.update(project_id=target['project_id'],project_name=target['project_name'],
                embedding={k:embedding[k] for k in ('provider','base_url','model')},
                chat={k:chat[k] for k in ('provider','base_url','model')} if chat else None,
                previous=previous,model_revision=revision,chat_ready=not blockers)
            # Keep the existing selection field for readers of saved selections.
            proposal['preview_id']=release_id.removeprefix('builder-')
            if not activate:return dict(proposal,preparation_required=release is None)
            lock.assert_owned(proof.physical_database_id);state['identity'].validate(proof)
            if active_selection()!=previous or model_store()._llm_config['revision']!=revision:raise ApiFailure('CONFIG_CONFLICT')
            root.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            if release is None:
                a.publish_run(root,path,state['reader'],release_id=release_id,source_snapshot_id=source_id,
                    source_mode='dataset-snapshot-v1',release_kind='PRODUCTION',approve=True)
                lock.assert_owned(proof.physical_database_id);state['identity'].validate(proof)
                if active_selection()!=previous or model_store()._llm_config['revision']!=revision:raise ApiFailure('CONFIG_CONFLICT')
            selected=dict(release_id=release_id,project_id=target['project_id'],project_name=target['project_name'],
                database=target['database'],database_id=proof.physical_database_id,namespace=target['namespace'],
                run_id=path.name,preview_id=proposal['preview_id'])
            store._persist_llm(dict(models,revision=revision+1,
                serving_pending=dict(selected=selected,embedding_test=test,code=None)))
            return dict(proposal,status='ACTIVE',active=selected)
        finally:lock.release()


def fixed_read(change):
    global _READ_RELEASE
    from kag.http_api.read_broker import _parameters,_BoundedOpener
    from kag.http_api.runtime import REQUEST_SECONDS
    from kag.retriever.neo4j import Neo4jRetrievalClient
    a._keys(change,('release_id','operation','parameters'))
    selected=active_selection()
    if selected is None or selected['release_id']!=change['release_id']:raise ApiFailure('RELEASE_MISMATCH')
    root=release_root(selected['release_id'])
    release=_READ_RELEASE
    if release is None or (release.root,release.release_id)!=(root,selected['release_id']):
        release=a.load_release(root,selected['release_id'])
    else:a._unchanged(release)
    validate_active_release(release)
    _READ_RELEASE=release
    descriptor=release.descriptor
    _parameters(change['operation'],change['parameters'],database=descriptor['database'],
        namespace=descriptor['namespace'],dimension=descriptor['dimension'],production=True)
    reader=Neo4jRetrievalClient(release.backend['reader_endpoint'],descriptor['database'],
        username=os.environ['KAG_NEO4J_USERNAME'],password=os.environ['KAG_NEO4J_PASSWORD'],
        namespace=descriptor['namespace'],dimension=descriptor['dimension'],timeout=REQUEST_SECONDS)
    reader._opener=_BoundedOpener()
    try:
        access=a._backend(reader,release,include_access=True)
        if change['operation']=='retrieval_vector':
            parameters=change['parameters'];found=[row for row in reader.indexes() if row['name']==parameters['index']]
            if (len(found)!=1 or found[0]['labelsOrTypes']!=[parameters['label']]
                    or found[0]['properties'] not in [[field] for _,field in a.TARGETS[parameters['label'].rsplit('.',1)[1]]]): a._invalid()
        rows=reader._query(change['operation'],change['parameters'])
        if a._backend(reader,release,include_access=True)!=access:a._invalid('SOURCE_VALIDATION_FAILED')
        validate_active_release(release)
        return dict(release_id=release.release_id,rows=rows)
    finally:
        close=getattr(reader._opener,'close',None)
        if callable(close):close()


def trial(change,token):
    """Retrieve one owned run without changing the selected Chat graph or models."""
    from kag.builder.structure import target_state
    from kag.retriever.neo4j import Neo4jRetrievalClient
    from kag.retriever.retriever import Retriever
    from kag.vector_contract import valid_vector
    from kag.http_api.read_broker import _BoundedOpener
    a._keys(change,('project_id','run_id','model_identity','vector','top_k','expand'))
    if (type(change['project_id']) is not int or not 1<=change['project_id']<=2147483647
            or type(change['top_k']) is not int or not 1<=change['top_k']<=10 or type(change['expand']) is not bool):
        raise ApiFailure('INVALID_REQUEST')
    path,receipt=_run_directory(change['run_id'],change['project_id'])
    identity=receipt['identity']
    if change['model_identity']!=identity['model_identity'] or not valid_vector(change['vector'],identity['dimension']):
        raise ApiFailure('RELEASE_MISMATCH')
    with target_state(change['project_id'],token,for_write=False) as state:
        target=state['target'];proof=state['proof']
        if (proof.physical_database_id!=identity['database_id'] or any(target[k]!=identity[k]
                for k in ('project_id','project_name','database','namespace','endpoints'))):a._invalid()
        lock=GraphLock(os.environ.get('KAG_BUILDER_LOCK_ROOT','/run/kag-locks'),proof.physical_database_id,
            dict(run_id='inspect-'+path.name,scope='PRODUCTION',**{k:target[k] for k in ('project_id','namespace','database')}),
            backend_proof=proof,backend_session=state['identity'])
        lock.acquire()
        reader=None
        try:
            raw,schema=a.release_contract(identity['namespace'],production=True);contract=a._json(raw)
            reader=Neo4jRetrievalClient(target['endpoints']['neo4j_http'],target['database'],
                username=os.environ['KAG_NEO4J_USERNAME'],password=os.environ['KAG_NEO4J_PASSWORD'],
                namespace=target['namespace'],dimension=identity['dimension'],timeout=5)
            reader._opener=_BoundedOpener()
            state['identity'].validate(proof)
            items=Retriever(reader,None,contract).retrieve_vector(change['vector'],top_k=change['top_k'],expand=change['expand'])
            state['identity'].validate(proof)
            return dict(contract_version='builder-retrieval-v1',project_id=target['project_id'],run_id=change['run_id'],
                schema_contract=schema.__dict__,model_identity=identity['model_identity'],dimension=identity['dimension'],
                graph_fingerprint=receipt['stages']['verify']['fingerprint'],items=items)
        finally:
            if reader is not None:reader._opener.close()
            lock.release()
