-- Destroys one Segment's events; the caller drops and recreates events_no_delete around the transaction.
-- Binds: segment_id.
DELETE FROM events WHERE segment_id = ?;
