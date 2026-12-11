'use strict';

function createAdminAI(options = {}) {
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? '';
  const model = options.model || process.env.OPENAI_ADMIN_MODEL || 'gpt-4.1-mini';
  const fetchImpl = options.fetch || globalThis.fetch;

  async function generate(snapshot) {
    if (!apiKey) return { enabled: false, generatedAt: new Date().toISOString(), summary: 'AI is not configured. Add OPENAI_API_KEY to the backend environment.', priorities: [], recommendations: [] };
    const safe = {
      generatedAt: snapshot.generatedAt,
      counts: snapshot.counts,
      finance: snapshot.finance,
      operationalFlags: snapshot.operationalFlags,
    };
    const response = await fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: [
          { role: 'system', content: 'You are PRYDER Admin AI. Analyse only the aggregate operational metrics supplied. Do not invent facts, identify people, infer personal attributes, or claim to have taken actions. Highlight safety issues first. Recommendations must be read-only suggestions for a human administrator. Never recommend automatically confirming payments, paying drivers, refunding, suspending users, approving identity documents, or resolving SOS. Output JSON with keys summary (string), priorities (array of objects with severity critical|high|normal, title, detail), recommendations (array of strings). Keep it concise and base every statement on supplied numbers.' },
          { role: 'user', content: JSON.stringify(safe) },
        ],
        text: { format: { type: 'json_object' } },
        max_output_tokens: 700,
      }),
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok) throw new Error(`Admin AI request failed (HTTP ${response.status})`);
    const data = await response.json();
    const raw = data.output?.flatMap(item => item.content || []).find(item => item.type === 'output_text')?.text || data.output_text;
    const parsed = JSON.parse(raw || '{}');
    const priorities = Array.isArray(parsed.priorities) ? parsed.priorities.slice(0, 8).map(item => ({
      severity: ['critical', 'high', 'normal'].includes(item.severity) ? item.severity : 'normal',
      title: String(item.title || 'Review recommended').slice(0, 120),
      detail: String(item.detail || '').slice(0, 500),
    })) : [];
    const recommendations = Array.isArray(parsed.recommendations) ? parsed.recommendations.slice(0, 8).map(item => String(item).slice(0, 400)) : [];
    return {
      enabled: true,
      generatedAt: new Date().toISOString(),
      summary: String(parsed.summary || 'Review the current operational metrics.').slice(0, 1200),
      priorities,
      recommendations,
    };
  }
  return { enabled: !!apiKey, model, generate };
}

module.exports = { createAdminAI };
