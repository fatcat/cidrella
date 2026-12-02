-- When a user's sessions were last ended everywhere (a password change or
-- reset, a role change, the user removed), and why. Sessions are each box's
-- own, so ending them on the controller leaves a member's open: a member ends
-- any of its sessions for the user that began no later than this
-- (endedForUser in models/session.js, SEC-070-07). Data of record, written by
-- the controller alone.
ALTER TABLE users ADD COLUMN sessions_ended_at TEXT;
ALTER TABLE users ADD COLUMN sessions_end_reason TEXT;
