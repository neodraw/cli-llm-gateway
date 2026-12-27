// Built-in SSE test chat runner for the Test tab.

import { t } from './i18n.mjs';
import { resolveTestEffectiveModel } from './renderTest.mjs';

export function buildOpenAiHistoryForTest(messages = []) {
  return messages
    .filter((m) => !m.isError && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => {
      if (m.role === 'user' && m.imageDataUrl) {
        const parts = [];
        if (m.text) parts.push({ type: 'text', text: m.text });
        parts.push({ type: 'image_url', image_url: { url: m.imageDataUrl } });
        return { role: 'user', content: parts };
      }
      return { role: m.role, content: m.text };
    });
}

export function createTestChatRunner({ state, root, apiFetch, render, onAfterResponse }) {
  function scrollTestLogToBottom() {
    const log = root.querySelector('[data-role="test-log"]');
    if (log) log.scrollTop = log.scrollHeight;
  }

  async function sendTestMessage() {
    if (state.testSending) return;
    const text = state.testInput.trim();
    const attachment = state.testAttachment;
    if (!text && !attachment) return;

    state.testMessages.push({
      role: 'user',
      text: text || (attachment ? 'Describe this image.' : ''),
      imageDataUrl: attachment?.dataUrl || null,
      imageName: attachment?.name || null,
    });

    const payloadMessages = buildOpenAiHistoryForTest(state.testMessages);
    const assistantMsg = { role: 'assistant', text: '', streaming: true, meta: '', isError: false };
    state.testMessages.push(assistantMsg);
    state.testInput = '';
    state.testAttachment = null;
    state.testSending = true;
    const controller = new AbortController();
    state.testAbort = controller;
    render();
    scrollTestLogToBottom();

    const effectiveModel = resolveTestEffectiveModel(state.testModel, state.testCustomModel, state.presets);
    const reqPayload = {
      model: effectiveModel,
      stream: true,
      messages: payloadMessages,
    };
    if (state.testReasoning) {
      reqPayload.reasoning_effort = state.testReasoning;
    }
    const t0 = performance.now();
    try {
      const res = await apiFetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqPayload),
        signal: controller.signal,
      });

      const ct = res.headers.get('content-type') || '';
      if (!res.ok) {
        let errText = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          errText = j?.error?.message || errText;
        } catch {
          // ignore parse error
        }
        throw new Error(errText);
      }

      let resolvedModel = effectiveModel;
      if (ct.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const dataStr = line.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') continue;
            try {
              const chunk = JSON.parse(dataStr);
              if (chunk.model) resolvedModel = chunk.model;
              if (chunk.x_gateway?.reasoning_fallback) {
                assistantMsg.reasoningFallback = chunk.x_gateway.reasoning_fallback;
              }
              const delta = chunk.choices?.[0]?.delta?.content;
              if (typeof delta === 'string' && delta) {
                assistantMsg.text += delta;
                const nodes = root.querySelectorAll('.test-msg-text');
                const lastNode = nodes[nodes.length - 1];
                if (lastNode) lastNode.textContent = assistantMsg.text;
                scrollTestLogToBottom();
              }
            } catch {
              // ignore non-JSON SSE line
            }
          }
        }
      } else {
        const json = await res.json();
        if (json.model) resolvedModel = json.model;
        if (json.x_gateway?.reasoning_fallback) {
          assistantMsg.reasoningFallback = json.x_gateway.reasoning_fallback;
        }
        assistantMsg.text = json.choices?.[0]?.message?.content || '';
      }

      const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
      assistantMsg.meta = `${resolvedModel} · ${elapsedSec}${t(state.lang, 'secUnit')}`;
      assistantMsg.streaming = false;
    } catch (err) {
      assistantMsg.streaming = false;
      if (err?.name === 'AbortError') {
        if (!assistantMsg.text) assistantMsg.text = '—';
      } else {
        assistantMsg.isError = true;
        assistantMsg.text = err?.message || 'Request failed';
      }
    } finally {
      state.testSending = false;
      state.testAbort = null;
      render();
      scrollTestLogToBottom();
      apiFetch('/v1/stats')
        .then((r) => r.json())
        .then((s) => {
          state.stats = s;
        })
        .catch(() => {});
      onAfterResponse?.();
    }
  }

  return { sendTestMessage };
}
