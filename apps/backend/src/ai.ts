import { GoogleGenAI } from '@google/genai';

// ──────────────────────────────────────────────
// Gemini Client Setup
// ──────────────────────────────────────────────

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  throw new Error('GEMINI_API_KEY is not set. Please create apps/backend/.env from .env.example');
}

const ai = new GoogleGenAI({ apiKey });
const MODEL = 'gemini-2.5-flash';

// ──────────────────────────────────────────────
// Shared helper
// ──────────────────────────────────────────────

async function generateText(prompt: string): Promise<string> {
  const response = await ai.models.generateContent({
    model: MODEL,
    contents: prompt,
  });
  return response.text ?? '(No response from model)';
}

// ──────────────────────────────────────────────
// Agent-specific AI functions
// ──────────────────────────────────────────────

/**
 * Auto-PR Engineer: Given an issue title + body, generate code to fix it.
 */
export async function generateCodeForIssue(
  title: string,
  body: string | null,
): Promise<string> {
  const prompt = `You are an expert software engineer working on an autonomous SDLC pipeline called "Schema Swarm".

A new GitHub issue has been assigned to you. Your job is to analyze the issue and write a plan + code snippet that would resolve it.

Issue Title: ${title}
Issue Description: ${body ?? '(no description provided)'}

Provide:
1. A brief analysis of what needs to be done.
2. A TypeScript code snippet that addresses the core requirement.
3. A suggested Pull Request title and description.

Keep your response concise and practical.`;

  return generateText(prompt);
}

/**
 * AI Code Reviewer: Given a PR title + diff/body, return code review comments.
 */
export async function reviewPullRequest(
  title: string,
  body: string | null,
): Promise<string> {
  const prompt = `You are an expert code reviewer working on an autonomous SDLC pipeline called "Schema Swarm".

A Pull Request has been submitted for review. Analyze it and provide constructive feedback.

PR Title: ${title}
PR Description / Diff Summary: ${body ?? '(no description provided)'}

Provide:
1. An overall assessment (approve / request changes / comment).
2. A list of specific issues or suggestions (if any).
3. At least one positive observation about the change.

Keep your review structured and professional.`;

  return generateText(prompt);
}

/**
 * Auto-Documenter: Given a merged PR title + body, generate updated documentation.
 */
export async function generateDocumentation(
  title: string,
  body: string | null,
): Promise<string> {
  const prompt = `You are a technical writer working on an autonomous SDLC pipeline called "Schema Swarm".

A Pull Request has just been merged. Update the project's documentation to reflect this change.

PR Title: ${title}
PR Description: ${body ?? '(no description provided)'}

Generate:
1. A changelog entry for this change.
2. A short paragraph for the README explaining this new feature or fix.
3. Any important notes for developers using this feature.

Write in clear, simple language.`;

  return generateText(prompt);
}
