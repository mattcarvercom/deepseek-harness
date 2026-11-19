-- Removes one Session row after its exclusive Segments are gone.
-- Binds: session_id.
DELETE FROM sessions WHERE session_id = ?;
