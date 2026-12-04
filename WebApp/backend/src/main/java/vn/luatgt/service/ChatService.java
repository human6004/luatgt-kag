package vn.luatgt.service;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import vn.luatgt.dto.ChatRequest;
import vn.luatgt.exception.ApiErrors;
import vn.luatgt.integration.KagClient;
import vn.luatgt.model.ChatMessage;
import vn.luatgt.repository.ChatRepository;
import vn.luatgt.repository.ContentRepository;

@Service
public class ChatService {
    private final ChatRepository chats; private final ContentRepository contents; private final ContentService data; private final KagClient kag; private final RateLimit rate;
    private final KagSchema schema; private final LegalUnitService units;
    // ponytail: one monolith instance admits 8 concurrent streams; use a shared admission limit when running multiple replicas.
    private final Semaphore streams=new Semaphore(8);
    private final ConcurrentHashMap<UUID,Pending> pending=new ConcurrentHashMap<>();
    private record StreamEvent(String type,JsonNode payload) {}
    private final class Pending {
        final ChatMessage chat; final FutureTask<JsonNode> call; final CountDownLatch drained=new CountDownLatch(1);
        final ArrayDeque<StreamEvent> updates=new ArrayDeque<>();
        final Map<String,ObjectNode> steps=new LinkedHashMap<>();
        int sequence;
        int streamedChars;
        boolean answerStreamed;
        boolean responseClosed;
        Pending(ChatMessage chat,java.util.function.Function<Pending,JsonNode> answer) {
            this.chat=chat;
            this.call=new FutureTask<>(()->answer.apply(this));
        }
        synchronized void publish(JsonNode event) {
            if(!chat.state.equals("PROCESSING")||Thread.currentThread().isInterrupted()) throw new CancellationException();
            updates.add(new StreamEvent("progress",recordStep(this,event)));
            notifyAll();
        }
        synchronized void publishAnswer(JsonNode frame) {
            if(!chat.state.equals("PROCESSING")||Thread.currentThread().isInterrupted()) throw new CancellationException();
            String type=frame.path("type").asText();
            JsonNode body=frame.path("answer");
            if(!Set.of("answer_start","answer_delta","answer_replace").contains(type)||!body.isObject()) return;
            ObjectNode out=data.mapper().createObjectNode()
                .put("schemaVersion",1)
                .put("messageId",chat.id.toString())
                .put("requestId",chat.id.toString())
                .put("sequence",++sequence);
            if("answer_start".equals(type)) {
                answerStreamed=true;
                out.put("verificationStatus",body.path("verificationStatus").asText("pending"));
            } else if("answer_delta".equals(type)) {
                String delta=body.path("delta").asText("");
                if(delta.isEmpty()||streamedChars+delta.length()>20000) return;
                answerStreamed=true;
                streamedChars+=delta.length();
                if(updates.size()>=64&&!updates.isEmpty()&&"answer_delta".equals(updates.peekLast().type())) {
                    ObjectNode tail=(ObjectNode)updates.peekLast().payload();
                    tail.put("delta",tail.path("delta").asText("")+delta);
                    notifyAll();
                    return;
                }
                out.put("delta",delta);
            } else {
                String content=body.path("content").asText("");
                if(content.length()>20000) return;
                answerStreamed=!content.isEmpty();
                streamedChars=content.length();
                out.put("content",content);
                if(body.has("verificationStatus")) out.put("verificationStatus",body.path("verificationStatus").asText());
            }
            updates.add(new StreamEvent(type,out));
            notifyAll();
        }
        synchronized void retractAnswer() {
            if(!answerStreamed||!chat.state.equals("PROCESSING")) return;
            answerStreamed=false;
            streamedChars=0;
            ObjectNode out=data.mapper().createObjectNode()
                .put("schemaVersion",1)
                .put("messageId",chat.id.toString())
                .put("requestId",chat.id.toString())
                .put("sequence",++sequence)
                .put("content","")
                .put("verificationStatus","pending");
            updates.add(new StreamEvent("answer_replace",out));
            notifyAll();
        }
    }
    public ChatService(ChatRepository chats,ContentRepository contents,ContentService data,KagClient kag,RateLimit rate,KagSchema schema,LegalUnitService units) { this.chats=chats; this.contents=contents; this.data=data; this.kag=kag; this.rate=rate; this.schema=schema; this.units=units; }
    private ChatMessage start(UUID owner,ChatRequest input) {
        var chat=new ChatMessage(); chat.ownerId=owner; chat.question=input.message(); chat.conversationId=input.conversationId(); chat.state="PROCESSING"; return chats.append(chat);
    }
    private record Context(ChatMessage root,List<ChatMessage> earlier,List<ChatMessage> recent) {}

    private Context context(UUID owner,UUID id) {
        if(id==null) return null;
        var root=chats.findByIdAndOwnerIdAndConversationIdIsNull(id,owner).filter(row->row.deletedAt==null).orElseThrow(ApiErrors::missing);
        var recent=new ArrayList<>(chats.recentTurns(owner,id,PageRequest.of(0,4)));
        Collections.reverse(recent);
        var cursor=root.contextThrough==null?root:chats.findById(root.contextThrough).orElseThrow();
        var candidates=new ArrayList<ChatMessage>();
        if(root.contextThrough==null) candidates.add(root);
        candidates.addAll(chats.turnsAfter(owner,id,cursor.createdAt,cursor.id,PageRequest.of(0,4)));
        var earlier=new ArrayList<ChatMessage>();
        for(var turn:candidates) {
            if(earlier.size()==4||turn.state.equals("PROCESSING")||recent.stream().anyMatch(item->item.id.equals(turn.id))) break;
            earlier.add(turn);
        }
        return new Context(root,earlier,recent);
    }

    private Map<String,String> contextTurn(ChatMessage turn) {
        return Map.of("question",clip(turn.question),"answer",
            ("ANSWERED".equals(turn.state)||"CLARIFY".equals(turn.state))&&turn.answer!=null?clip(turn.answer):"");
    }

    private String clip(String text) {
        if(text.length()<=1000) return text;
        return text.substring(0,Character.isHighSurrogate(text.charAt(999))?999:1000);
    }

    @org.springframework.beans.factory.annotation.Value("${app.kag-query-timeout-seconds:600}")
    private int queryTimeoutSeconds;

    private ObjectNode contextStep(String status,String detail) {
        return data.mapper().createObjectNode().put("stepId","context").put("stage","context").put("status",status)
            .put("title","Xác định câu hỏi").put("detail",detail);
    }
    private JsonNode answer(Pending job,Context context,long deadline) {
        var chat=job.chat;
        job.publish(contextStep("running","Đang đọc câu hỏi và ngữ cảnh hội thoại."));
        var root=context==null?null:context.root();
        List<Map<String,String>> earlier=context==null?List.of():context.earlier().stream().map(this::contextTurn).toList();
        List<Map<String,String>> recent=context==null?List.of():context.recent().stream().map(this::contextTurn).toList();
        KagClient.ChatContext prepared;
        boolean fallback=false;
        try {
            var contextReq=request(chat.ownerId,chat.question);
            String summary=root==null?"":Objects.toString(root.contextSummary,"");
            prepared=kag.chatContext(contextReq,summary,earlier,recent,deadline,chat.id,job::publishAnswer);
            if(prepared==null) prepared=kag.chatContext(contextReq,summary,earlier,recent,deadline);
        } catch(RuntimeException e) {
            job.retractAnswer();
            prepared=new KagClient.ChatContext(chat.question,"","","");
            earlier=List.of();
            fallback=true;
        }
        if(prepared.clarification().isEmpty()&&prepared.reply().isEmpty()) job.retractAnswer();
        String contextDetail=fallback?"Dùng câu hỏi gốc để tra cứu.":!prepared.clarification().isEmpty()?"Cần bổ sung thông tin để tra cứu.":
            !prepared.reply().isEmpty()?"Có thể trả lời trực tiếp trong hội thoại.":"Đã xác định câu hỏi cần tra cứu.";
        if(!prepared.searchQueries().isEmpty()) {
            contextDetail="Đã chuẩn bị "+prepared.searchQueries().size()+" truy vấn từ câu hỏi và ngữ cảnh.";
        }
        job.publish(contextStep("completed",contextDetail));
        if(!earlier.isEmpty()) chats.updateContext(chat.ownerId,root.id,root.contextThrough,context.earlier().getLast().id,prepared.summary());
        if(!prepared.clarification().isEmpty())
            return data.mapper().createObjectNode().put("state","CLARIFY").put("clarification",prepared.clarification());
        if(!prepared.reply().isEmpty())
            return data.mapper().createObjectNode().put("state","ANSWERED").put("reply",prepared.reply());
        chat.understoodQuestion=prepared.question().equals(chat.question.strip())?null:prepared.question();
        Map<String,Object> query=new HashMap<>(request(chat.ownerId,prepared.question()));
        if(!prepared.searchQueries().isEmpty()) query.put("search_queries",prepared.searchQueries());
        var result=kag.query(query,chat.id,deadline,job::publish,job::publishAnswer);
        return result!=null?result:kag.query(query,chat.id,deadline,job::publish);
    }
    private Map<String,Object> request(UUID owner,String question) { return Map.of("user_id",owner,"message",question,"context_id","","schema_contract",schema.identity()); }
    private void complete(ChatMessage chat,JsonNode response) {
        if(response!=null&&response.size()==2&&"ANSWERED".equals(response.path("state").asText())&&
                response.path("reply").isTextual()&&!response.path("reply").asText().isBlank()&&response.path("reply").asText().length()<=500) {
            chat.state="ANSWERED"; chat.mode="reply"; chat.answer=response.path("reply").asText(); chats.save(chat); return;
        }
        if(response!=null&&response.size()==2&&response.path("state").asText().equals("CLARIFY")&&
                response.path("clarification").isTextual()&&!response.path("clarification").asText().isBlank()&&
                response.path("clarification").asText().length()<=500) {
            chat.state="CLARIFY"; chat.answer=response.path("clarification").asText(); chats.save(chat); return;
        }
        if(response!=null&&response.isObject()&&"KAG_ABSTAINED".equals(response.path("state").asText())) {
            String reason=response.path("reason").asText();
            if(response.size()==1 || response.size()==2&&Set.of("no_source","out_of_scope","expired").contains(reason)) {
                chat.state="KAG_ABSTAINED"; chat.mode=reason.isEmpty()?null:reason; chats.save(chat); return;
            }
        }
        if(response==null||!response.path("answer").isTextual()||response.path("answer").asText().isBlank()||response.path("answer").asText().length()>20000||!response.path("citations").isArray()||response.path("citations").isEmpty()||response.path("citations").size()>20)
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"KAG trả về câu trả lời thiếu căn cứ");
        for(var citation:response.path("citations")) {
            if(response.path("contract_version").asText().equals("graph-chat-v1")) {
                if(!citation.path("source").path("contract_version").asText().equals("graph-source-v1")||
                    !citation.path("source").path("text").equals(citation.path("quote")))
                    throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Trích dẫn không khớp bản nguồn của đồ thị");
                continue;
            }
            if(!citation.path("doc_id").isTextual()||!citation.path("unit_id").isTextual()||citation.path("unit_id").asText().isBlank()) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"Trích dẫn KAG không hợp lệ");
            var source=contents.findByKindAndExternalId("documents",citation.path("doc_id").asText());
            if(source.isEmpty()||!source.get().published||!data.isEffective(source.get())) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"KAG dẫn văn bản chưa xuất bản hoặc hết hiệu lực");
            if(!citation.path("quote").isTextual()||!units.citation(citation.path("doc_id").asText(),citation.path("unit_id").asText(),citation.path("quote").asText())) throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,"KAG dẫn unit chưa xuất bản, sai văn bản hoặc trích đoạn không có trong nguồn");
        }
        chat.answer=response.path("answer").asText(); chat.citations=data.write(response.path("citations")); chat.state="ANSWERED";
        String mode=response.path("mode").asText();
        if(Set.of("answer","cases","related").contains(mode)) chat.mode=mode;
        chats.save(chat);
    }
    private Map<String,Object> view(ChatMessage c) {
        var result=new LinkedHashMap<String,Object>(Map.of("id",c.id,"conversationId",c.conversationId==null?c.id:c.conversationId,
            "conversationTitle",Objects.toString(c.conversationTitle,""),
            "question",c.question,"answer",c.answer==null?"":c.answer,"citations",parse(c.citations),"state",c.state,"createdAt",c.createdAt));
        result.put("progress",c.progress==null?List.of():parse(c.progress));
        if(c.mode!=null) result.put(Set.of("reply","answer","cases","related").contains(c.mode)?"mode":"reason",c.mode);
        if(c.understoodQuestion!=null&&!"PROCESSING".equals(c.state)) result.put("understoodQuestion",c.understoodQuestion);
        if("UNAVAILABLE".equals(c.state)) result.put("reason",Objects.toString(c.mode,"technical"));
        return result;
    }
    private JsonNode parse(String value) { try { return data.mapper().readTree(value); } catch(Exception e) { throw new IllegalStateException(e); } }
    public StreamingResponseBody progress(UUID owner,ChatRequest input) {
        return progress(owner,input,true);
    }
    public StreamingResponseBody progress(UUID owner,ChatRequest input,boolean sendProgress) {
        if(!streams.tryAcquire()) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"Đang có nhiều truy vấn, vui lòng thử lại");
        long deadline=System.currentTimeMillis()+1000L*queryTimeoutSeconds;
        Pending job;
        try {
            rate.check("chat:"+owner,20,60);
            var context=context(owner,input.conversationId()); var chat=start(owner,input);
            job=new Pending(chat,work->answer(work,context,deadline)); pending.put(chat.id,job);
        } catch(RuntimeException e) {streams.release();throw e;}
        return output -> {
            Map<String,Object> started;
            synchronized(job) {started=view(job.chat);}
            Thread.startVirtualThread(()->{
                try {job.call.run();}
                finally {synchronized(job) {job.drained.countDown();job.notifyAll();release(job);}}
            });
            try {
                emit(output,"started",started);
                while(true) {
                    StreamEvent update;
                    synchronized(job) {
                        if(!job.chat.state.equals("PROCESSING")) break;
                        long remaining=deadline-System.currentTimeMillis();
                        if(remaining<=0) {
                            job.chat.mode="CHAT_TIMEOUT";unavailable(job);job.call.cancel(true);break;
                        }
                        if(job.updates.isEmpty()&&!job.call.isDone())
                            job.wait(Math.min(1000,remaining));
                        if(!job.chat.state.equals("PROCESSING")) break;
                        var next=job.updates.poll();
                        if(next==null&&job.call.isDone()) {
                            complete(job.chat,job.call.get());
                            break;
                        }
                        update=next;
                    }
                    if(update!=null) {
                        if(sendProgress) emit(output,update.type(),update.payload());
                    }
                    else {
                        output.write(": waiting\n\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));output.flush();
                    }
                }
                synchronized(job) {emit(output,job.chat.state.equals("UNAVAILABLE")?"error":"done",view(job.chat));}
            } catch(CancellationException e) {
                synchronized(job) {emit(output,job.chat.state.equals("CANCELLED")?"done":"error",view(job.chat));}
            } catch(UncheckedIOException e) {
                synchronized(job) {unavailable(job);job.call.cancel(true);}
                throw e;
            } catch(ExecutionException|RuntimeException e) {
                synchronized(job) {
                    if(job.chat.state.equals("PROCESSING")&&e.getCause() instanceof ResponseStatusException failure&&
                        failure.getBody().getProperties()!=null&&failure.getBody().getProperties().get("code") instanceof String code)
                        job.chat.mode=code.equals("EMBEDDING_PROXY_POLICY_UNVERIFIED")?"EMBEDDING_PROXY_UNVERIFIED":code;
                    unavailable(job);emit(output,job.chat.state.equals("CANCELLED")?"done":"error",view(job.chat));
                }
            } catch(InterruptedException e) {
                Thread.currentThread().interrupt();
                synchronized(job) {unavailable(job);job.call.cancel(true);}
            } catch(IOException e) {
                synchronized(job) {unavailable(job);job.call.cancel(true);}
                throw new UncheckedIOException(e);
            } finally {
                synchronized(job) {job.responseClosed=true;release(job);}
            }
        };
    }
    private ObjectNode recordStep(Pending job,JsonNode next) {
        ObjectNode event=next.deepCopy();
        event.put("schemaVersion",1).put("sequence",++job.sequence).put("messageId",job.chat.id.toString())
            .put("requestId",job.chat.id.toString());
        job.steps.put(event.path("stepId").asText(),event);
        job.chat.progress=data.write(data.mapper().valueToTree(job.steps.values()));
        return event;
    }
    private void closeSteps(Pending job,String status,String detail) {
        for(var step:job.steps.values()) {
            if(step.path("status").asText().equals("running"))
                step.put("status",status).put("detail",detail).put("sequence",++job.sequence);
        }
        job.chat.progress=data.write(data.mapper().valueToTree(job.steps.values()));
    }
    private void unavailable(Pending job) {
        if(job.chat.state.equals("PROCESSING")) {closeSteps(job,"failed","Bước xử lý bị gián đoạn.");job.chat.state="UNAVAILABLE";chats.save(job.chat);}
    }
    private void release(Pending job) {
        synchronized(job) {
            // Cancellation completes a Future before its interrupted HTTP worker has actually drained.
            if(job.responseClosed&&job.drained.getCount()==0&&pending.remove(job.chat.id,job)) streams.release();
        }
    }
    public Map<String,Object> stop(UUID owner,UUID id) {
        rate.check("chat-stop:"+owner,60,60);
        var job=pending.get(id);
        if(job==null) {
            var chat=chats.findById(id).filter(row->row.ownerId.equals(owner)).orElseThrow(ApiErrors::missing);
            if(chat.state.equals("PROCESSING")) throw new ResponseStatusException(HttpStatus.CONFLICT,"Chưa xác nhận được lượt đang xử lý. Tải lại lịch sử để kiểm tra.");
            return view(chat);
        }
        synchronized(job) {
            if(!job.chat.ownerId.equals(owner)) throw ApiErrors.missing();
            if(job.chat.state.equals("PROCESSING")) {
                closeSteps(job,"cancelled","Đã dừng theo yêu cầu.");
                job.updates.clear();
                job.answerStreamed=false;
                job.chat.state="CANCELLED";job.chat.answer=null;job.chat.citations="[]";chats.save(job.chat);
                job.notifyAll();
                job.call.cancel(true);
            }
            return view(job.chat);
        }
    }
    private void emit(OutputStream output,String event,Object value) {
        try { output.write(("event: "+event+"\ndata: "+data.mapper().writeValueAsString(value)+"\n\n").getBytes(java.nio.charset.StandardCharsets.UTF_8)); output.flush(); }
        catch(IOException e) { throw new UncheckedIOException(e); }
    }
    public record HistoryPage(List<Map<String,Object>> rows,String nextCursor) {}
    @org.springframework.transaction.annotation.Transactional(readOnly=true)
    public HistoryPage history(UUID owner,String cursor,UUID selected) {
        if(selected!=null) chats.findByIdAndOwnerIdAndConversationIdIsNull(selected,owner)
            .filter(row->row.deletedAt==null).orElseThrow(ApiErrors::missing);
        var before=java.time.Instant.now();
        var beforeId=new UUID(0,0);
        if(cursor!=null) {
            try {
                var parts=cursor.split("\\|",-1);
                if(parts.length!=2) throw new IllegalArgumentException();
                before=java.time.Instant.parse(parts[0]);
                beforeId=UUID.fromString(parts[1]);
            } catch(IllegalArgumentException|java.time.format.DateTimeParseException e) {
                throw ApiErrors.bad("Mốc lịch sử không hợp lệ. Hãy tải lại lịch sử.");
            }
        }
        var ids=chats.recentConversationIds(owner,before,beforeId,PageRequest.of(0,51));
        boolean more=ids.size()>50;
        ids=ids.subList(0,Math.min(50,ids.size()));
        if(ids.isEmpty()&&selected==null) return new HistoryPage(List.of(),"");
        var lastId=ids.isEmpty()?null:ids.get(ids.size()-1);
        if(selected!=null&&!ids.contains(selected)) {ids=new ArrayList<>(ids);ids.add(selected);}
        var rows=chats.conversationHistory(owner,ids);
        String next=more?rows.stream().filter(row->lastId.equals(row.conversationId==null?row.id:row.conversationId))
            .findFirst().map(row->row.createdAt+"|"+lastId).orElse(""):"";
        return new HistoryPage(rows.stream().map(row->{
            Pending job=pending.get(row.id);
            if(job!=null && job.chat.ownerId.equals(owner)) synchronized(job) {return view(job.chat);}
            return view(row);
        }).toList(),next);
    }
    @org.springframework.transaction.annotation.Transactional
    public void deleteConversation(UUID owner,UUID id) {
        var root=chats.lockConversation(owner,id).orElseThrow(ApiErrors::missing);
        if(root.deletedAt!=null) return;
        if(chats.processingTurns(owner,id)>0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Cuộc trò chuyện đang trả lời. Hãy dừng và thử xóa lại.");
        chats.hideConversation(owner,id,java.time.Instant.now());
    }
    @org.springframework.transaction.annotation.Transactional
    public void renameConversation(UUID owner,UUID id,String title) {
        var root=chats.lockConversation(owner,id).filter(row->row.deletedAt==null).orElseThrow(ApiErrors::missing);
        String normalized=title.strip();
        if(normalized.isBlank()||normalized.length()>200) throw ApiErrors.bad("Tên cuộc trò chuyện cần từ 1 đến 200 ký tự.");
        chats.renameConversation(owner,root.id,normalized);
    }
}
