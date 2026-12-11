/** Shared provider and terminal settings for offline native Codex canaries (C-E2E-57). */
export const offlineCodexConfig = `model_provider = "fixture"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
requires_openai_auth = false
[tui]
screen_reader_detection_done = true
`;
