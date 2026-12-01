-- Chỉ nạp vào MySQL của project luatgt-e2e-fixture. Runner gán @fixture_user từ tài khoản USER thử nghiệm.
START TRANSACTION;
SET @attempt = UUID_TO_BIN(UUID());
SET @rule = (SELECT rule_id FROM exam_rule WHERE total_questions = 3 AND minimum_correct = 2 AND critical_slots = 1 LIMIT 1);
SET @question_set = (SELECT set_id FROM exam_rule WHERE rule_id = @rule);
INSERT INTO exam_attempt (attempt_id,user_id,rule_id,set_id,started_at,expires_at,submitted_at,score,critical_failed,passed)
VALUES (@attempt,UUID_TO_BIN(@fixture_user),@rule,@question_set,UTC_TIMESTAMP(6)-INTERVAL 2 MINUTE,UTC_TIMESTAMP(6)+INTERVAL 1 MINUTE,UTC_TIMESTAMP(6),3,FALSE,TRUE);
INSERT INTO attempt_question (attempt_question_id,attempt_id,set_question_id,set_id,revision_id,display_position)
SELECT UUID_TO_BIN(UUID()),@attempt,sq.set_question_id,sq.set_id,sq.revision_id,sq.source_no-1
FROM set_question sq WHERE sq.set_id = @question_set;
INSERT INTO attempt_answer (attempt_question_id,option_id,revision_id)
SELECT aq.attempt_question_id,o.option_id,aq.revision_id
FROM attempt_question aq JOIN answer_option o ON o.revision_id = aq.revision_id AND o.is_correct
WHERE aq.attempt_id = @attempt;
COMMIT;
