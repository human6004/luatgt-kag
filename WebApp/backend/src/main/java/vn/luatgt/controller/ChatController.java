package vn.luatgt.controller;

import jakarta.validation.Valid;
import java.util.*;
import org.springframework.http.*;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import vn.luatgt.dto.ChatRequest;
import vn.luatgt.service.AuthService;
import vn.luatgt.service.ChatService;

@RestController @RequestMapping("/api/chat")
public class ChatController {
    private final ChatService service;
    public ChatController(ChatService service) { this.service=service; }
    @PostMapping(value="/stream",produces=MediaType.TEXT_EVENT_STREAM_VALUE)
    ResponseEntity<StreamingResponseBody> stream(@Valid @RequestBody ChatRequest input,JwtAuthenticationToken auth,
            @RequestParam(defaultValue="false") boolean progress) {
        var owner=AuthService.user(auth);
        return ResponseEntity.ok().contentType(MediaType.TEXT_EVENT_STREAM).cacheControl(CacheControl.noStore()).header("X-Accel-Buffering","no").body(service.progress(owner,input,progress));
    }
    @PostMapping("/{id}/stop") Map<String,Object> stop(@PathVariable UUID id,JwtAuthenticationToken auth) {return service.stop(AuthService.user(auth),id);}
    @GetMapping ResponseEntity<List<Map<String,Object>>> history(@RequestParam(required=false) String before,@RequestParam(required=false) UUID selected,JwtAuthenticationToken auth) {
        var page=service.history(AuthService.user(auth),before,selected);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Next-Cursor",page.nextCursor()).body(page.rows());
    }
    @DeleteMapping("/{id}") @ResponseStatus(HttpStatus.NO_CONTENT)
    void deleteConversation(@PathVariable UUID id,JwtAuthenticationToken auth) { service.deleteConversation(AuthService.user(auth),id); }
    public record RenameRequest(@jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max=200) String title) {}
    @PatchMapping("/{id}") @ResponseStatus(HttpStatus.NO_CONTENT)
    void renameConversation(@PathVariable UUID id,@Valid @RequestBody RenameRequest input,JwtAuthenticationToken auth) {
        service.renameConversation(AuthService.user(auth),id,input.title());
    }
}
