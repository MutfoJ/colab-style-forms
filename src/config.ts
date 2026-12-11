/** Typed access to the extension's settings (contributes.configuration in package.json). */

import * as vscode from 'vscode';

export const SECTION = 'colabForms';

export type CodeLensMode = 'params' | 'title' | 'off';
export type ChipMode = 'whenCodeHidden' | 'always' | 'never';

export interface PanelSettings {
  followSelection: boolean;
  revealCellOnFocus: boolean;
  density: 'compact' | 'comfortable';
  titleSize: 'small' | 'medium' | 'large' | 'x-large';
  fontSize: number;
  layout: 'auto' | 'stacked' | 'columns';
  accentColor: string;
  cardColors: boolean;
}

export function settings() {
  const c = vscode.workspace.getConfiguration(SECTION);
  return {
    codeLensMode: c.get<CodeLensMode>('codeLens.mode', 'params'),
    chipMode: c.get<ChipMode>('statusBar.showParams', 'whenCodeHidden'),
    chipMax: Math.max(0, c.get<number>('statusBar.maxParams', 6)),
    autoCollapse: c.get<boolean>('autoCollapseFormCells', true),
    respectRunAuto: c.get<boolean>('respectRunAuto', true),
    diagnostics: c.get<boolean>('diagnostics.enabled', true),
    panel: {
      followSelection: c.get<boolean>('panel.followSelection', true),
      revealCellOnFocus: c.get<boolean>('panel.revealCellOnFocus', true),
      density: c.get<PanelSettings['density']>('panel.density', 'comfortable'),
      titleSize: c.get<PanelSettings['titleSize']>('panel.titleSize', 'medium'),
      fontSize: c.get<number>('panel.fontSize', 0),
      layout: c.get<PanelSettings['layout']>('panel.layout', 'auto'),
      accentColor: c.get<string>('panel.accentColor', ''),
      cardColors: c.get<boolean>('panel.cardColors', true),
    } satisfies PanelSettings,
  };
}
