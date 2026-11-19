-- Reads every Segment in one Session's history: its head and all shared ancestors.
-- Binds: head segment_id.
SELECT member_id FROM segment_paths WHERE segment_id = ?;
