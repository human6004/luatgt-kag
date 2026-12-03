package vn.luatgt.repository;
import vn.luatgt.model.LawRelation;
import java.util.*;
import org.springframework.data.jpa.repository.JpaRepository;
public interface LawRelationRepository extends JpaRepository<LawRelation,UUID> {
    boolean existsByPredecessorOrSuccessor(UUID predecessor,UUID successor);
}
