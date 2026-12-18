import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Runtime } from '../runtime.js';
import { fileBrief, reviewSummary, taskContext, ToolError } from './tools.js';

/** Puts the instructions first and the tool output in a delimited section after them. */
function buildMessage(instructions: string, heading: string, output: string): string {
  return `${instructions}\n\n--- ${heading} ---\n${output}\n--- end of ${heading} ---`;
}

export function reviewChangeText(output: string, focus?: string): string {
  const lines = [
    'Review the pending change described below.',
    'Check the callers of the listed called symbols to see whether the change breaks them,',
    'look first at the files with the most importers, name the tests to run,',
    'and report concrete bugs with file:line. Do not report style issues.',
  ];
  if (focus !== undefined) lines.push(`The reviewer especially cares about: ${focus}`);
  return buildMessage(lines.join(' '), 'repolens review_summary', output);
}

export function startTaskText(task: string, output: string): string {
  const instructions =
    `Task: ${task}\n\n` +
    'Start by reading the listed files, then follow the import links between them to see how they fit together. ' +
    'Then plan the change and name the tests to run once it is done.';
  return buildMessage(instructions, 'repolens task_context', output);
}

export function beforeEditingText(file: string, output: string): string {
  const instructions =
    `You are about to edit ${file}. ` +
    'Before changing it, consider the symbols that many files use, and check the importers for code your change could break. ' +
    'After editing, run the listed tests.';
  return buildMessage(instructions, 'repolens file_brief', output);
}

function userMessage(description: string, text: string): GetPromptResult {
  return { description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

/** A required string argument must hold something besides whitespace. */
function requireText(value: string, name: string): string {
  const trimmed = value.trim();
  if (trimmed === '') throw new ToolError(`Argument "${name}" must not be empty.`);
  return trimmed;
}

/** Optional text arguments count as absent when blank, because clients send "" for skipped fields. */
function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Runs a prompt. A ToolError (no --root, unknown file) reaches the client as a protocol error with
 * the tool's message; anything else is logged to stderr first, like `respond` does for tools.
 */
async function runPrompt(run: () => Promise<GetPromptResult>): Promise<GetPromptResult> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ToolError) && error instanceof Error) {
      process.stderr.write(`repolens: prompt failed: ${error.message}\n`);
    }
    throw error;
  }
}

/** Registers the prompts that clients such as Claude Code list as slash commands. */
export function registerPrompts(server: McpServer, runtime: Runtime): void {
  server.registerPrompt(
    'review_change',
    {
      title: 'Review the pending change',
      description:
        'Runs review_summary on the working tree (or against a base ref) and asks for a review that checks callers, importers and tests.',
      argsSchema: {
        ref: z
          .string()
          .optional()
          .describe('Base branch or commit to compare against, e.g. "main"; default HEAD'),
        focus: z.string().optional().describe('What the review should look at most closely'),
      },
    },
    ({ ref, focus }) =>
      runPrompt(async () => {
        const base = optionalText(ref);
        const output = await reviewSummary(runtime, base === undefined ? {} : { ref: base });
        return userMessage(
          'Review the pending change',
          reviewChangeText(output, optionalText(focus)),
        );
      }),
  );

  server.registerPrompt(
    'start_task',
    {
      title: 'Start a task',
      description:
        'Runs task_context for a task in plain words and asks for a plan based on the matching files and tests.',
      argsSchema: {
        task: z.string().min(1).describe('The task, in plain words'),
        path: z
          .string()
          .optional()
          .describe('Only look at files under this directory, e.g. "src/"'),
      },
    },
    ({ task, path }) =>
      runPrompt(async () => {
        const query = requireText(task, 'task');
        const dir = optionalText(path);
        const output = await taskContext(
          runtime,
          dir === undefined ? { query } : { query, path: dir },
        );
        return userMessage('Start a task', startTaskText(query, output));
      }),
  );

  server.registerPrompt(
    'before_editing',
    {
      title: 'Prepare to edit a file',
      description:
        'Runs file_brief for one file and asks to check its widely used symbols, importers and tests before changing it.',
      argsSchema: {
        file: z.string().min(1).describe('Indexed file path, e.g. "src/auth.ts"'),
      },
    },
    ({ file }) =>
      runPrompt(async () => {
        const path = requireText(file, 'file');
        const output = await fileBrief(runtime, { path });
        return userMessage('Prepare to edit a file', beforeEditingText(path, output));
      }),
  );
}
