-- Destroys one Segment row after its events, cold locator, and path rows are gone.
-- Binds: segment_id.
DELETE FROM segments WHERE segment_id = ?;
