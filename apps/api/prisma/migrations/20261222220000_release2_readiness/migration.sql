-- F8.1 Release 2 readiness (US-804): the API's role keeps only the rights it uses.
-- These records of what was sent, published, proposed, suggested or linked are
-- never deleted by the API (a removed code link is dismissed, not deleted).
-- Company erasure (US-419, US-805) runs as the owner and still removes them.

REVOKE DELETE ON sync_jobs FROM dp_app;
REVOKE DELETE ON external_references FROM dp_app;
REVOKE DELETE ON ado_proposals FROM dp_app;
REVOKE DELETE ON code_links FROM dp_app;
REVOKE DELETE ON ai_suggestions FROM dp_app;
REVOKE DELETE ON agent_handoffs FROM dp_app;
