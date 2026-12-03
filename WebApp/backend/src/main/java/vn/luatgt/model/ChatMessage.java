package vn.luatgt.model;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;

@Entity @Table(name="chat_messages")
public class ChatMessage {
    @Id public UUID id = UUID.randomUUID();
    public UUID ownerId;
    public UUID conversationId;
    @Column(insertable=false,updatable=false) public Instant deletedAt;
    @Column(length=200,insertable=false,updatable=false) public String conversationTitle;
    @Column(columnDefinition="text",insertable=false,updatable=false) public String contextSummary;
    @Column(insertable=false,updatable=false) public UUID contextThrough;
    @Column(columnDefinition="longtext") public String question;
    @Column(columnDefinition="text") public String understoodQuestion;
    @Column(columnDefinition="longtext") public String answer;
    @Column(columnDefinition="longtext") public String citations = "[]";
    @Column(columnDefinition="text") public String progress;
    public String state;
    @Column(length=32) public String mode;
    public String feedback;
    @Column(length=1000) public String feedbackNote;
    public boolean resolved;
    @Column(length=1000) public String resolution;
    public Instant createdAt = Instant.now();
}

