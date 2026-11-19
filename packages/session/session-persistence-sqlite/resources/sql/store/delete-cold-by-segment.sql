-- Retires one Segment's cold payload locator.
-- Binds: segment_id.
DELETE FROM cold_segments WHERE segment_id = ?;
