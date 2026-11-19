-- Removes one Segment from every path; the caller drops and recreates paths_no_delete around the transaction.
-- Binds: segment_id, segment_id.
DELETE FROM segment_paths WHERE segment_id = ? OR member_id = ?;
