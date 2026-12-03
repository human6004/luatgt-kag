package vn.luatgt.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.List;
import java.util.UUID;

public record DocumentDeletionRequest(@NotEmpty @Size(max=600) List<@NotNull @Valid Item> rows) {
    public record Item(@NotNull UUID id, @NotNull @Min(0) Long version) {}
}
