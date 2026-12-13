// Visualization generators. For each format we ask Claude to return a JSON
// document describing the visualization, then the Visualize tab renders it.
//
// Keeping the prompts + schemas in one place so renderers stay dumb.

import { callClaude } from './api.js';

export const FORMATS = [
  {
    id: 'summary',
    label: 'Summary',
    icon: 'file',
    blurb: 'TL;DR, key points with timestamps, who it is for, and a verdict.',
  },
  {
    id: 'timeline',
    label: 'Timeline',
    icon: 'list',
    blurb: 'What happens when — click any moment to jump there.',
  },
  {
    id: 'tree',
    label: 'Concept tree',
    icon: 'git',
    blurb: 'A real tree diagram of the ideas. Save it as an image.',
  },
  {
    id: 'flashcards',
    label: 'Flashcards',
    icon: 'target',
    blurb: 'Question/answer cards to test yourself. Click a card to flip it.',
  },
  {
    id: 'mindmap',
    label: 'Mindmap',
    icon: 'git',
    blurb: 'Branching tree of ideas radiating from the central topic.',
  },
  {
    id: 'illustration',
    label: 'Illustration',
    icon: 'sparkles',
    blurb: 'Visual infographic — colored cards with emoji and one-liners.',
  },
  {
    id: 'workbook',
    label: 'Workbook',
    icon: 'edit',
    blurb: 'Interactive exercises, prompts, and reflection space.',
  },
  {
    id: 'guidebook',
    label: 'Guidebook',
    icon: 'book',
    blurb: 'Chapter-by-chapter explainer with key points and takeaways.',
  },
  {
    id: 'playbook',
    label: 'Playbook',
    icon: 'target',
    blurb: 'Tactical plays — when to use them, how, and pitfalls.',
  },
  {
    id: 'steps',
    label: 'Step-by-step',
    icon: 'list',
    blurb: 'Numbered linear path from start to finish.',
  },
];

const TREE_SCHEMA = `{
  "title": "central topic — short",
  "subtitle": "one-line framing",
  "branches": [
    { "label": "main idea", "color": "amber|blue|green|purple|pink|cyan",
      "children": [ { "label": "sub-idea", "children": [{ "label": "detail" }] } ] }
  ]
}`;

const SCHEMAS = {
  summary: `{
  "title": "short title",
  "tldr": "2-3 sentence summary",
  "key_points": [ { "point": "one clear point", "time": "m:ss or empty" } ],
  "who_for": "who will get the most from this video",
  "verdict": "one honest line: is it worth watching and why"
}`,
  timeline: `{
  "title": "short title",
  "events": [ { "time": "m:ss", "title": "what happens", "detail": "one sentence" } ]
}`,
  tree: TREE_SCHEMA,
  flashcards: `{
  "title": "deck title",
  "cards": [ { "q": "question", "a": "short answer", "time": "m:ss or empty" } ]
}`,
  mindmap: `{
  "title": "central topic — short",
  "subtitle": "one-line framing",
  "branches": [
    {
      "label": "main branch label",
      "color": "amber|blue|green|purple|pink|cyan",
      "children": [
        { "label": "sub-idea", "children": [{ "label": "leaf detail" }] }
      ]
    }
  ]
}`,
  illustration: `{
  "title": "headline",
  "subtitle": "supporting line",
  "sections": [
    { "emoji": "single emoji", "heading": "short heading", "body": "1-2 sentences", "color": "amber|blue|green|purple|pink|cyan" }
  ]
}`,
  workbook: `{
  "title": "workbook title",
  "intro": "1-2 sentence framing for the learner",
  "modules": [
    {
      "title": "module title",
      "lesson": "2-4 sentence explanation in plain language",
      "key_terms": ["term 1", "term 2"],
      "exercises": [
        { "type": "reflect|fill_blank|quiz", "prompt": "the question", "hint": "optional", "answer": "optional for quiz" }
      ]
    }
  ]
}`,
  guidebook: `{
  "title": "guidebook title",
  "subtitle": "what the reader will learn",
  "chapters": [
    {
      "title": "chapter title",
      "intro": "2-3 sentences setting up the chapter",
      "key_points": ["bullet 1", "bullet 2", "bullet 3"],
      "example": "concrete example from the video",
      "takeaway": "the one thing to remember"
    }
  ]
}`,
  playbook: `{
  "title": "playbook title",
  "subtitle": "who this is for",
  "plays": [
    {
      "name": "play name",
      "when": "the trigger / situation",
      "how": ["step 1", "step 2", "step 3"],
      "outcome": "what success looks like",
      "pitfalls": ["watch out for X"]
    }
  ]
}`,
  steps: `{
  "title": "guide title",
  "goal": "what you'll have at the end",
  "prerequisites": ["thing 1", "thing 2"],
  "steps": [
    { "title": "step title", "what": "what you do (1-2 sentences)", "why": "why it matters", "tip": "optional pro tip" }
  ]
}`,
};

const INSTRUCTIONS = {
  summary: 'Write a sharp summary. TL;DR first, then 5-8 key points in the order they appear, each with the [m:ss] marker where it is said (empty string if the transcript has no markers). Be concrete — numbers, names, steps.',
  timeline: 'Build a timeline of the video with 8-16 events in time order. Each event uses the exact [m:ss] marker from the transcript where it starts. Titles max 8 words.',
  tree: 'Map the ideas as a tree. The title is the central topic. 3-6 main branches; each has 2-4 children; some children have 1-3 short details. Labels max 5 words. Pick a different color per branch.',
  flashcards: 'Make 10-15 flashcards that test real understanding (why/how, not trivia). Answers max 2 sentences. Add the [m:ss] marker where the answer is explained (empty if none).',
  mindmap: 'Map the conceptual structure of the video as a tree. The title is the central topic. Top-level branches are the 4-7 main themes. Each branch has 2-5 child nodes; some children may have 1-3 leaf details. Keep every label tight (max 6 words). Use color to visually distinguish branches.',
  illustration: 'Compress the video into a visual infographic with 5-8 sections. Each section gets one emoji, a short heading, and 1-2 sentences of body copy. Pick varied colors. Aim for stand-alone clarity — someone glancing at this should grasp the gist without watching.',
  workbook: 'Convert the video into a self-paced learning workbook. Create 3-5 modules. Each module has a short lesson, 2-4 key terms drawn from the transcript, and 2-3 exercises (mix reflect prompts, fill-in-the-blank, and quiz questions). Exercises should make the learner actively engage with the material.',
  guidebook: 'Rewrite the video as a structured guidebook with 4-7 chapters. Each chapter has an intro, 3-5 key points, a concrete example (drawn from what the speaker actually said), and a one-line takeaway. Write in clear, accessible prose — like a great teacher walking a student through the material.',
  playbook: 'Reformat the video as an action playbook. Extract 4-7 distinct "plays" — actionable patterns, frameworks, or tactics the speaker shared. For each play, capture when to use it, the step-by-step how, the expected outcome, and 1-2 common pitfalls. This is for someone who wants to apply the ideas, not just understand them.',
  steps: 'Distill the video into a linear step-by-step guide of 5-10 steps that someone could follow to achieve the same outcome the video describes. Each step has a what, a why, and optionally a tip. List any prerequisites up front.',
};

function buildPrompt({ format, video, transcript, arabic, lang }) {
  const schema = SCHEMAS[format];
  const instr = INSTRUCTIONS[format];
  const langNote = arabic
    ? '\nIMPORTANT: All natural-language fields (titles, headings, body, prompts, etc.) must be in Arabic (العربية). Keep proper nouns, tool names, and URLs in their original form. JSON keys MUST stay in English.'
    : (lang && lang !== 'en'
      ? `\nIMPORTANT: All natural-language text fields should be in the same language as the transcript (${lang}). JSON keys MUST stay in English.`
      : '');
  return `You are a learning designer. Convert the video below into a ${format} visualization. ${instr}${langNote}

Video: "${video.title}"
Channel: ${video.uploader}
Duration: ${video.duration_hms}

Return ONLY valid JSON matching exactly this schema (no markdown fences, no prose before or after):

${schema}

Transcript:
${transcript}`;
}

export async function generateVisualization({ format, video, transcript, timed, lang, arabic, signal }) {
  if (!SCHEMAS[format]) throw new Error(`Unknown format: ${format}`);
  // Timestamped text (lines start with [m:ss]) lets formats cite real moments.
  const src = timed || transcript;
  const trimmed = src.length > 90000 ? src.slice(0, 90000) + '\n...[truncated]' : src;
  const raw = await callClaude({
    prompt: buildPrompt({ format, video, transcript: trimmed, arabic, lang }),
    maxTokens: 4000,
    signal,
  });

  let json = raw.trim();
  const fence = json.match(/```(?:json)?\n([\s\S]*?)\n```/);
  if (fence) json = fence[1].trim();
  const objStart = json.indexOf('{');
  const objEnd = json.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) json = json.slice(objStart, objEnd + 1);
  try {
    return JSON.parse(json);
  } catch (e) {
    throw new Error('Model returned unparseable JSON: ' + e.message.slice(0, 120));
  }
}

// Convert a generated visualization back into Markdown for export.
export function visualizationToMarkdown(format, data, video) {
  const header = `# ${data.title || video.title}\n\n*From: ${video.title} — ${video.uploader}*\n\n${data.subtitle || data.intro || ''}\n`;
  switch (format) {
    case 'summary':
      return `# ${data.title || video.title}\n\n*From: ${video.title} — ${video.uploader}*\n\n**TL;DR:** ${data.tldr || ''}\n\n## Key points\n\n${(data.key_points || []).map(k => `- ${k.time ? `[${k.time}] ` : ''}${k.point}`).join('\n')}\n\n**Who it is for:** ${data.who_for || ''}\n\n**Verdict:** ${data.verdict || ''}\n`;
    case 'timeline':
      return header + '\n' + (data.events || []).map(e => `- **${e.time}** — ${e.title}${e.detail ? `: ${e.detail}` : ''}`).join('\n') + '\n';
    case 'flashcards':
      return header + '\n' + (data.cards || []).map((c, i) => `${i + 1}. **Q:** ${c.q}\n   **A:** ${c.a}${c.time ? ` _(${c.time})_` : ''}`).join('\n') + '\n';
    case 'tree':
    case 'mindmap':
      return header + '\n' + renderMindmapMD(data.branches || [], 0);
    case 'illustration':
      return header + '\n' + (data.sections || []).map(s => `## ${s.emoji || ''} ${s.heading}\n\n${s.body}\n`).join('\n');
    case 'workbook':
      return header + '\n' + (data.modules || []).map((m, i) => {
        const ex = (m.exercises || []).map((e, j) => `${j + 1}. **[${e.type}]** ${e.prompt}${e.hint ? `\n   _Hint: ${e.hint}_` : ''}${e.answer ? `\n   _Answer: ${e.answer}_` : ''}`).join('\n');
        const terms = (m.key_terms || []).map(t => `\`${t}\``).join(', ');
        return `## Module ${i + 1}: ${m.title}\n\n${m.lesson}\n\n${terms ? `**Key terms:** ${terms}\n\n` : ''}### Exercises\n\n${ex}\n`;
      }).join('\n');
    case 'guidebook':
      return header + '\n' + (data.chapters || []).map((c, i) =>
        `## Chapter ${i + 1}: ${c.title}\n\n${c.intro}\n\n${(c.key_points || []).map(p => `- ${p}`).join('\n')}\n\n${c.example ? `> ${c.example}\n\n` : ''}**Takeaway:** ${c.takeaway}\n`
      ).join('\n');
    case 'playbook':
      return header + '\n' + (data.plays || []).map((p, i) =>
        `## Play ${i + 1}: ${p.name}\n\n**When:** ${p.when}\n\n**How:**\n\n${(p.how || []).map((s, j) => `${j + 1}. ${s}`).join('\n')}\n\n**Outcome:** ${p.outcome}\n\n${(p.pitfalls || []).length ? `**Pitfalls:**\n\n${p.pitfalls.map(x => `- ${x}`).join('\n')}\n` : ''}`
      ).join('\n');
    case 'steps': {
      const prereq = (data.prerequisites || []).length ? `## Prerequisites\n\n${data.prerequisites.map(p => `- ${p}`).join('\n')}\n\n` : '';
      const goal = data.goal ? `**Goal:** ${data.goal}\n\n` : '';
      return header + '\n' + goal + prereq + (data.steps || []).map((s, i) =>
        `### Step ${i + 1}: ${s.title}\n\n${s.what}\n\n_Why:_ ${s.why}${s.tip ? `\n\n**Tip:** ${s.tip}` : ''}\n`
      ).join('\n');
    }
    default:
      return header;
  }
}

function renderMindmapMD(branches, depth) {
  return branches.map(b => {
    const indent = '  '.repeat(depth);
    const line = `${indent}- ${b.label}`;
    if (b.children && b.children.length) return line + '\n' + renderMindmapMD(b.children, depth + 1);
    return line;
  }).join('\n');
}
