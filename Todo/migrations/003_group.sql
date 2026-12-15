-- 003_group.sql: tasks made together for several people share a group_id, so an edit to one reaches the others.
ALTER TABLE tasks ADD COLUMN group_id INTEGER;
CREATE INDEX tasks_group ON tasks (group_id);
-- Backfill: one row per person made in the same second by the same person with the same title were made together.
UPDATE tasks SET group_id = (
  SELECT MIN(t2.id) FROM tasks t2
  WHERE t2.created_by = tasks.created_by AND t2.title = tasks.title
    AND substr(t2.created_at,1,19) = substr(tasks.created_at,1,19) AND t2.deleted_at IS NULL
) WHERE deleted_at IS NULL
  AND (SELECT COUNT(*) FROM tasks t3 WHERE t3.created_by = tasks.created_by AND t3.title = tasks.title
       AND substr(t3.created_at,1,19) = substr(tasks.created_at,1,19) AND t3.deleted_at IS NULL) > 1;
