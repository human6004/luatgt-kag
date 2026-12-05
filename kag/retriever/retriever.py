"""Question embedding -> vector targets -> exact graph evidence, no Solver."""
import math
import re
from functools import cached_property

from kag.builder.codec import canonical_json, decode_properties
from kag.vector_contract import TARGETS, valid_vector as _valid_vector
from kag.retriever.neo4j import APPROVED, positive_limit


def unit_chain(identity, lookup):
    doc_id, parent = lookup(identity)
    seen = {identity}
    while parent and parent not in seen:
        source = lookup(parent)
        if source is None or source[0] != doc_id:
            break
        seen.add(parent)
        yield parent
        parent = source[1]


def _article_references(text, metadata):
    from kag.legal_prompts import _reference_bindings, document_number_matches
    article = metadata.get('dieu_number')
    text = re.sub(r'\bĐiều\s+này\b',f'Điều {article}',' '.join(text.split()),flags=re.I)
    return {(clause, point) for section in text.split(';')
            for number, reference, clause, point in _reference_bindings(section)
            if clause and (reference is None or reference == f'điều {article}')
            and (number is None or document_number_matches(metadata,number))}


def _refers_to_clause(references, metadata):
    clause = 'khoản '+metadata['khoan_number']
    letter = metadata.get('diem_letter')
    points = {point for parent,point in references if parent == clause}
    if letter:
        return 'điểm '+letter in points or points == {None}
    return bool(points)


def _same_article_referrers(records, selected):
    targets = {}
    for record in selected:
        metadata = record.metadata
        article = metadata.get('dieu_number')
        clause = metadata.get('khoan_number')
        if article and clause and metadata.get('unit_type') in ('Khoan', 'Diem'):
            targets.setdefault((record.doc_id, article), []).append(record)
    matched = {}
    for record in records:
        metadata = record.metadata
        article = metadata.get('dieu_number')
        sources = targets.get((record.doc_id, article))
        if not sources or metadata.get('unit_type') != 'Khoan' or not metadata.get('khoan_number'):
            continue
        references = _article_references(record.source_text,metadata)
        for source in sources:
            if record.entity_id != source.entity_id and _refers_to_clause(references,source.metadata):
                matched.setdefault((source.entity_type,source.entity_id), []).append((record.entity_type,record.entity_id))
    return matched


class Retriever:
    def __init__(self,reader,embed,contract,*,search_k=10,expansion_limit=50,source_records=()):
        positive_limit(search_k)
        positive_limit(expansion_limit)
        if set(contract['relations'])!=set(APPROVED) or set(contract['node_types'])!=set(TARGETS):
            raise ValueError('retriever requires the current entity and predicate schema')
        if embed is not None and not callable(embed):
            raise ValueError('query embedding callable required')
        self.reader,self.embed,self.contract = reader,embed,contract
        self.search_k,self.expansion_limit = search_k,expansion_limit
        self.namespace = contract['namespace']
        self.source_records = source_records
        self.dimension = getattr(reader,'dimension',3072)
        if type(self.dimension) is not int or not 1<=self.dimension<=65536:
            raise ValueError('invalid vector dimension')

    def _hydrate(self,keys):
        records = self.reader.read_nodes([list(key) for key in sorted(keys)])
        result = {}
        for record in records:
            kinds = [kind for kind in TARGETS if self.namespace+'.'+kind in record['labels']]
            if len(kinds)!=1:
                raise ValueError('ambiguous evidence entity type')
            kind = kinds[0]
            props = decode_properties(record['properties'],self.contract['node_properties'][kind])
            key = self.namespace+'.'+kind,props['id']
            if key not in keys or key in result or props['name']!=props['id']:
                raise ValueError('missing, duplicate or mismatched exact evidence identity')
            texts = {prop:record['properties'].get(prop,'') for prop,_ in TARGETS[kind]}
            if any(not isinstance(text,str) for text in texts.values()):
                raise ValueError('evidence source text must remain exact Text')
            result[key] = {'entity_type':key[0],'entity_id':key[1],
                'doc_id':props['id'] if kind=='LegalDocument' else props['doc_id'],
                'unit_id':props['id'] if kind=='LegalUnit' else props.get('unit_id'),
                'sign_id':props['id'] if kind=='TrafficSign' else None,
                'source_texts':texts,'score':None,'vector_sources':[],'graph_context':[]}
        if set(result)!=set(keys):
            raise ValueError('exact evidence readback incomplete')
        return result

    @cached_property
    def _units(self):
        return {r.entity_id:r for r in self.source_records
                if r.entity_type == self.namespace+'.LegalUnit' and r.field == 'text'}

    def _unit_link(self, identity):
        record = self._units.get(identity)
        if record is not None:
            return record.doc_id, record.metadata.get('parent_id')

    def same_article_referrers(self, evidence, *, priority=()):
        priority = set(priority)
        selected = [self._units[item['unit_id']] for item in evidence
                    if item['entity_type'] == self.namespace+'.LegalUnit'
                    and item['unit_id'] in self._units and (item['score'] is not None
                         or (item['entity_type'],item['unit_id']) in priority)]
        return _same_article_referrers(self._units.values(), selected)

    def _law_identity_source(self, question, wanted, kind):
        from kag.legal_prompts import _fold_reference_keyword

        query = _fold_reference_keyword(question)
        intent = r'\bluat\s+(?:nao|(?:so\s+)?bao\s+nhieu)\b'
        if not re.search(intent, query):
            return None
        query = re.sub(intent + r'|\b(?:dieu|khoan|diem)\s+[\da-z]+\b', ' ', query)

        def phrases(text):
            words = re.findall(r'[a-z]+', text)
            return set(zip(words, words[1:]))

        topic = phrases(query)
        laws = {record.doc_id for record in self.source_records
                if record.entity_type == self.namespace+'.LegalDocument'
                and record.field == 'title' and (record.metadata.get('loai') or '').casefold() == 'luật'}
        types = ('Dieu', 'Khoan') if kind == 'Dieu' else (kind,)
        ranked = []
        for record in self._units.values():
            metadata = record.metadata
            if record.doc_id not in laws or metadata.get('unit_type') not in types or not all(
                value is None or str(metadata.get(key) or '').casefold() == value
                for key, value in wanted.items()
            ):
                continue
            score = len(topic & phrases(_fold_reference_keyword(record.source_text)))
            if score >= 2:
                ranked.append((record, score))
        # Prefer a matching clause over repeating its whole article.
        scoped = {record.doc_id for record, _ in ranked if record.metadata.get('unit_type') != 'Dieu'}
        ranked = [(record, score) for record, score in ranked
                  if record.metadata.get('unit_type') != 'Dieu' or record.doc_id not in scoped]
        if not ranked:
            return None
        best = max(score for _, score in ranked)
        candidates = [record for record, score in ranked if score == best]
        if len({record.doc_id for record in candidates}) != 1:
            return None
        return min(candidates, key=lambda record: (len(record.source_text), record.entity_id))

    def _exact_keys(self, question, top_k):
        if not self.source_records:
            return []
        from kag.legal_prompts import _reference_bindings, document_title_question, document_number_matches, qcvn_matches
        title_number = document_title_question(question)
        if title_number:
            documents = {r.entity_id:r for r in self.source_records if r.entity_type == self.namespace+'.LegalDocument'
                         and r.field == 'title' and document_number_matches(r.metadata, title_number)}
            return [(r.entity_type,r.entity_id) for r in documents.values()] if len(documents) == 1 else []
        codes = {v.casefold() for v in re.findall(r'\b[A-ZĐ]{1,4}\.\d+[a-z]?(?:-\d+)?\b',question,re.I)}
        keys = []
        if codes:
            signs = {r.entity_id:r for r in self.source_records
                     if r.entity_type == self.namespace+'.TrafficSign' and r.field in ('moTa','mo_ta')}
            matches = [r for r in signs.values() if (r.metadata.get('ma_bien') or '').casefold() in codes
                       and qcvn_matches(question,r.metadata.get('qcvn'))]
            for record in sorted(matches,key=lambda r:r.entity_id):
                while record is not None:
                    key = record.entity_type,record.entity_id
                    if key in keys:
                        break
                    if len(keys) >= top_k:
                        return []
                    keys.append(key)
                    parent = record.metadata.get('parent_sign_id')
                    if not parent:
                        break
                    source = signs.get(parent)
                    if source is None or source.metadata.get('qcvn') != record.metadata.get('qcvn'):
                        return []
                    record = source
        bindings = _reference_bindings(question)
        # shortcut: only unambiguous typed references; multi-target questions retain semantic retrieval.
        if not bindings or any(len({b[i] for b in bindings if b[i] is not None}) > 1 for i in range(4)):
            return keys
        document, article, clause, point = max(bindings, key=lambda b: sum(v is not None for v in b))
        # if not document or not article:
        if not article:
            return keys
        wanted = dict(zip(('dieu_number','khoan_number','diem_letter'),
                          (value.split(' ',1)[1] if value else None for value in (article,clause,point))))
        kind = 'Diem' if point else 'Khoan' if clause else 'Dieu'
        if document:
            matches = [r for r in self._units.values() if (r.metadata.get('so_hieu') or '').casefold() == document.casefold()
                       and r.metadata.get('unit_type') == kind
                       and all(str(r.metadata.get(key) or '').casefold() == (value or '') for key,value in wanted.items())]
            if len(matches) != 1:
                return keys
            record = matches[0]
        else:
            record = self._law_identity_source(question, wanted, kind)
            if record is None:
                return keys
        chain = [record.entity_id, *unit_chain(record.entity_id, self._unit_link)]
        keys = list(dict.fromkeys([*keys, *((record.entity_type, identity) for identity in chain)]))
        return keys if len(keys) <= top_k else []

    def retrieve(self,question,*,top_k=10,expand=False,include_parents=False):
        positive_limit(top_k,self.search_k)
        if not isinstance(question,str) or not question.strip() or type(expand) is not bool:
            raise ValueError('nonempty exact question and boolean expansion required')
        exact = self._exact_keys(question, top_k)
        from kag.legal_prompts import document_title_question
        if self.source_records and document_title_question(question):
            return self._read_evidence(exact, {}, False) if exact else []
        if self.embed is None:
            raise ValueError('query embedding callable required')
        evidence = self.retrieve_vector(self.embed(question),top_k=top_k,expand=expand)
        if exact:
            # Retain existing context for applicability/conflict checks; anchors add no fabricated score.
            known = {(item['entity_type'],item['entity_id']) for item in evidence}
            anchors = self._read_evidence(exact, {}, expand)
            evidence = [item for item in anchors if (item['entity_type'],item['entity_id']) not in known] + evidence
        if include_parents:
            unit_type = self.namespace+'.LegalUnit'
            known = {(item['entity_type'],item['entity_id']) for item in evidence}
            parents = {(kind, parent) for kind, identity in known if kind == unit_type and identity in self._units
                       for parent in unit_chain(identity, self._unit_link)}
            if parents - known:
                evidence.extend(self._hydrate(parents - known).values())
        return evidence

    def retrieve_vector(self,vector,*,top_k=10,expand=False):
        positive_limit(top_k,self.search_k)
        if type(expand) is not bool:
            raise ValueError('boolean expansion required')
        if not _valid_vector(vector,self.dimension):
            raise ValueError('query embedding dimension or values invalid')
        hits = {}
        for kind,targets in TARGETS.items():
            for prop,_ in targets:
                rows = self.reader.vector_search(kind,prop,vector,self.search_k) or []
                if len(rows)>self.search_k:
                    raise ValueError('vector result exceeds requested bound')
                for row in rows:
                    identity,score = row.get('id'),row.get('score')
                    if (not isinstance(identity,str) or not identity
                            or type(score) not in (int,float) or not math.isfinite(score)
                            or not 0<=score<=1):
                        raise ValueError('vector result requires exact ID and cosine score in [0,1]')
                    key = self.namespace+'.'+kind,identity
                    source = {'property':prop,'score':score,'index':row.get('index')}
                    previous = hits.setdefault(key,{})
                    if prop not in previous or (score,str(source['index']))>(
                            previous[prop]['score'],str(previous[prop]['index'])):
                        previous[prop] = source
        ranked = sorted(hits,key=lambda key:(-max(s['score'] for s in hits[key].values()),key))[:top_k]
        if not ranked:
            return []
        return self._read_evidence(ranked, hits, expand)

    def _read_evidence(self, ranked, hits, expand):
        evidence = self._hydrate(set(ranked))
        for key in ranked:
            if key in hits:
                sources = sorted(hits[key].values(),key=lambda s:(-s['score'],s['property']))
                evidence[key].update(score=sources[0]['score'],vector_sources=sources)
        if expand:
            relations = self.reader.expand([list(key) for key in ranked],APPROVED,self.expansion_limit)
            if len(relations)>self.expansion_limit:
                raise ValueError('graph expansion exceeds bound')
            contexts = {}
            for relation in relations:
                try:
                    source,target = tuple(relation['from']),tuple(relation['to'])
                    rule = self.contract['relations'][relation['predicate']]
                    expected = self.namespace+'.'+rule['from_type'],self.namespace+'.'+rule['to_type']
                    if (len(source)!=2 or len(target)!=2 or (source[0],target[0])!=expected
                            or not isinstance(source[1],str) or not source[1]
                            or not isinstance(target[1],str) or not target[1]
                            or not (source in evidence or target in evidence)):
                        raise ValueError
                except (KeyError,TypeError,ValueError):
                    raise ValueError('unapproved or disconnected graph relation') from None
                for key in (source,target):
                    contexts.setdefault(key,{})[canonical_json(relation)] = relation
            added = set(contexts)-set(evidence)
            evidence.update(self._hydrate(added) if added else {})
            for key,context in contexts.items():
                evidence[key]['graph_context'] = [context[name] for name in sorted(context)]
            ranked.extend(sorted(added))
        return [evidence[key] for key in ranked]
