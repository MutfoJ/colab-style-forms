/**
 * What the panel shows for one form cell, built from the parsed source only (no VS Code
 * API), so the dev preview in dev/panel-preview renders exactly what the extension sends.
 */

import { displayValue, isExpressionValue, UiValue } from './literal';
import { LooseValue, optionLabel } from './loose';
import { MarkdownOptions, renderMarkdownBlock } from './markdown';
import { FormSpec, formHeading } from './parser';
import { validateParamValue } from './validation';

export type ItemModel =
  | { kind: 'markdown'; html: string }
  | {
      kind: 'param';
      key: string;
      name: string;
      line: number;
      type: string;
      value: UiValue;
      /** The value is an expression (e.g. `2 ** 10`), not a literal the control can show. */
      expression?: boolean;
      options?: { label: string; value: UiValue }[];
      allowInput?: boolean;
      min?: number;
      max?: number;
      step?: number;
      placeholder?: string;
      widget?: string;
      error?: string;
      warning?: string;
    };

export interface FormContent {
  /** `@title` text, else the first markdown heading, else undefined. */
  title?: string;
  hasTitle: boolean;
  runAuto: boolean;
  /** Only a `# @title` line: Colab shows just the title bar for such cells. */
  titleOnly: boolean;
  items: ItemModel[];
}

/** `keyPrefix` (the cell URI) makes each param key unique across the notebook. */
export function buildFormContent(spec: FormSpec, keyPrefix: string, md: MarkdownOptions = {}): FormContent {
  const heading = formHeading(spec);
  const items: ItemModel[] = [];
  let markdown: string[] = [];
  const flushMarkdown = () => {
    if (markdown.length) items.push({ kind: 'markdown', html: renderMarkdownBlock(markdown, md) });
    markdown = [];
  };

  for (const item of spec.items) {
    if (item.kind === 'markdown') {
      // A heading already used as the card title is not repeated in the body.
      if (item.line !== heading?.markdownLine) markdown.push(item.text);
      continue;
    }
    flushMarkdown();
    const p = item.param;
    const expression = isExpressionValue(p);
    const value = p.type === 'raw' || p.rawDropdown || expression ? p.valueText : displayValue(p);
    items.push({
      kind: 'param',
      key: `${keyPrefix}#${p.line}`,
      name: p.name,
      line: p.line,
      type: p.type,
      value,
      expression,
      options: p.options?.map(toOption),
      allowInput: p.allowInput,
      min: p.min,
      max: p.max,
      step: p.step,
      placeholder: p.placeholder,
      widget: p.widget,
      error: p.error,
      warning: p.error || expression ? undefined : validateParamValue(p, value),
    });
  }
  flushMarkdown();

  return {
    title: heading?.text,
    hasTitle: !!spec.title,
    runAuto: spec.title?.runAuto ?? false,
    titleOnly: spec.items.length === 0,
    items,
  };
}

function toOption(o: LooseValue): { label: string; value: UiValue } {
  if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') {
    return { label: optionLabel(o), value: o };
  }
  const label = optionLabel(o);
  return { label, value: label };
}
