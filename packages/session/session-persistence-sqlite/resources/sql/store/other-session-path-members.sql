-- Reads every Segment in the history of any Session other than one.
-- Binds: excluded session_id.
SELECT DISTINCT member_id FROM segment_paths
WHERE segment_id IN (SELECT head_segment_id FROM sessions WHERE session_id != ?);
