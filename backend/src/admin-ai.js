'use strict';

const SYSTEM_PROMPT = [
  'You are PRYDER Admin AI. Analyse only the aggregate operational metrics supplied.',
  'Do not invent facts, identify people, infer personal attributes, or claim to have taken actions.',
  'Highlight safety issues first. Recommendations must be read-only suggestions for a human administrator.',
  'Never recommend automatically confirming payments, paying drivers, refunding, suspending users, approving identity documents, or resolving SOS.',
  'Output valid JSON with keys summary (string), priorities (array of objects with severity critical|high|normal, title, detail), recommendations (array of strings).',
  'Keep it concise and base every statement on supplied numbers.'
].join(' ');

function createAdminAI(options = {}) {
  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY ?? '';
  const model = options.model || process.env.GEMINI_ADMIN_MODEL || 'gemini-3.5-flash-lite';
  const fetchImpl = options.fetch || globalThis.fetch;

  async function generate(snapshot) {
    if (!apiKey) {
      return {
        enabled: false,
        generatedAt: new Date().toISOString(),
        summary: 'Gemini admin AI is not configured. Add GEMINI_API_KEY to the backend environment.',
        priorities: [],
        recommendations: [],
      };
    }

    // Only the aggregate snapshot is sent. Never pass user, ride, payment-reference,
    // support-message, identity-document or precise-location records to the model.
    const safe = {
      generatedAt: snapshot.generatedAt,
      counts: snapshot.counts,
      finance: snapshot.finance,
      operationalFlags: snapshot.operationalFlags,
    };

    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(safe) }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            maxOutputTokens: 700,
            temperature: 0.2,
          },
        }),
        signal: AbortSignal.timeout(18000),
      },
    );

    if (!response.ok) {
      const status = response.status;
      if (status === 429) throw new Error('Gemini admin AI quota or rate limit reached (HTTP 429). Check Google AI Studio usage and rate limits.');
      if (status === 403) throw new Error('Gemini admin AI access denied (HTTP 403). Check that this Google AI Studio project is eligible for the selected API tier and that the key is enabled.');
      if (status === 400) throw new Error('Gemini admin AI rejected the request (HTTP 400). Check the configured model and request settings.');
      throw new Error(`Gemini admin AI request failed (HTTP ${status})`);
    }

    const data = await response.json();
    const raw = data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim();
    if (!raw) throw new Error('Gemini admin AI returned no usable text.');
    const parsed = JSON.parse(raw);

    const priorities = Array.isArray(parsed.priorities)
      ? parsed.priorities.slice(0, 8).map((item) => ({
          severity: ['critical', 'high', 'normal'].includes(item.severity) ? item.severity : 'normal',
          title: String(item.title || 'Review recommended').slice(0, 120),
          detail: String(item.detail || '').slice(0, 500),
        }))
      : [];
    const recommendations = Array.isArray(parsed.recommendations)
      ? parsed.recommendations.slice(0, 8).map((item) => String(item).slice(0, 400))
      : [];

    return {
      enabled: true,
      provider: 'Google Gemini',
      model,
      generatedAt: new Date().toISOString(),
      summary: String(parsed.summary || 'Review the current operational metrics.').slice(0, 1200),
      priorities,
      recommendations,
    };
  }

  return { enabled: !!apiKey, provider: 'Google Gemini', model, generate };
}

module.exports = { createAdminAI };
