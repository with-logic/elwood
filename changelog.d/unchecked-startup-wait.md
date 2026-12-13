Unchecked `sendPrompt` calls can opt into `startupWaitMs` on cold start or resume to send after a bounded wait for first readiness. Recognized dialogs continue to hold input.
