import type { PetOperation, PetState, PetStatus } from './connector-protocol.ts';

export type Language = 'zh' | 'en';
interface Messages {
  test: string; production: string; environmentUnknown: string; merchantUnknown: string;
  verifying: string; details: string;
  close: string; reconnect: string; export: string; polling: string; drag: string;
  petSize: string; closeSize: string;
  exported: string; exportFailed: string; menuFailed: string;
  reconnectFailed: string; actionFailed: string; resizeFailed: string;
  switched: string; switchFailed: string; rsa: string;
  baseline: string; amountsUnavailable: string; rateLimited: string;
  preview: string; statuses: Record<PetStatus, string>; notes: Record<PetStatus, string>;
  checked(time: string): string; success(count: number): string;
  unavailable(count: number): string;
}

export const messages: Record<Language, Messages> = {
  zh: {
    preview: '效果预览 · 非真实收款',
    test: '测试', production: '正式', environmentUnknown: '尚未验证环境', merchantUnknown: '尚未验证商户',
    verifying: '正在验证环境…',
    details: '连接详情', close: '关闭详情', reconnect: '重新连接', export: '导出皮肤',
    petSize: '宠物大小', closeSize: '关闭大小调整',
    polling: '每 5 秒检查成功支付', drag: '拖动移动，右键打开菜单。',
    exported: '已导出 Codex 皮肤，安装说明在 ZIP 内。', exportFailed: '导出失败，请选择一个未使用的 ZIP 文件名。',
    menuFailed: '菜单暂不可用，请从托盘操作。', reconnectFailed: '无法重新连接，请重启 Pancake。',
    actionFailed: '操作暂不可用，请重新连接后重试。',
    resizeFailed: '暂时无法调整宠物窗口大小。',
    switched: '环境已切换，正在建立新的支付基线。',
    switchFailed: '无法验证所选环境，请检查当前保存的选择。',
    rsa: '密钥使用其分配的环境。请在终端运行 pancake login，使用浏览器会话切换模式。',
    baseline: '正在建立支付基线，历史成功支付不会播放特效。', amountsUnavailable: '正在监听成功支付，金额暂不可用。',
    rateLimited: '支付查询已达到速率上限，桌宠会稍后重试。',
    statuses: {
      watching: '正在监听', initializing: '正在连接', auth_required: '未连接', recovering: '正在重连',
      cli_missing: '未找到 Pancake CLI', cli_incompatible: 'CLI 版本不兼容',
      environment_unverified: '环境未验证', sleeping: '休息中', stopped: '已停止',
    },
    notes: {
      watching: '正在监听新的成功支付。', initializing: '正在验证已保存的登录与环境。',
      auth_required: '请在终端运行 pancake login。', recovering: '连接暂不可用，正在重试。',
      cli_missing: '请安装 Pancake CLI 和 Node.js 后重新连接。', cli_incompatible: '请更新 Pancake CLI 后重新连接。',
      environment_unverified: '服务未验证当前环境，暂不监听支付。',
      sleeping: '正在休息，唤醒后会补查成功支付。', stopped: '桌宠已停止监听。',
    },
    checked: time => `上次检查完成于 ${time}`,
    success: count => `收到 ${count} 笔成功支付 ✨`, unavailable: count => `${count} 笔成功支付 · 金额暂不可用 ✨`,
  },
  en: {
    preview: 'Effect preview · no real payment',
    test: 'TEST', production: 'Production', environmentUnknown: 'Environment not verified', merchantUnknown: 'Merchant not verified',
    verifying: 'Verifying environment…',
    details: 'Connection details', close: 'Close details', reconnect: 'Reconnect', export: 'Export skin',
    petSize: 'Pet size', closeSize: 'Close size adjustment',
    polling: 'Checks successful payments every 5 seconds', drag: 'Drag to move; right-click for options.',
    exported: 'Codex skin exported. Installation instructions are inside the ZIP.', exportFailed: 'Export failed. Choose a new ZIP filename.',
    menuFailed: 'Menu unavailable. Try the tray menu.', reconnectFailed: 'Could not reconnect. Restart Pancake.',
    actionFailed: 'Action unavailable. Reconnect and try again.',
    resizeFailed: 'Could not resize the pet window.',
    switched: 'Environment switched. Building a new payment baseline.',
    switchFailed: 'Could not verify this environment. Check the saved selection.',
    rsa: 'RSA keys use their assigned environment. Run pancake login in your terminal to use a browser session.',
    baseline: 'Building the payment baseline. Historical successes will not celebrate.', amountsUnavailable: 'Watching successful payments. Amounts are temporarily unavailable.',
    rateLimited: 'Payment checks reached the rate limit. The pet will retry later.',
    statuses: {
      watching: 'Watching', initializing: 'Connecting', auth_required: 'Not connected', recovering: 'Reconnecting',
      cli_missing: 'Pancake CLI unavailable', cli_incompatible: 'Incompatible CLI version',
      environment_unverified: 'Environment unverified', sleeping: 'Sleeping', stopped: 'Stopped',
    },
    notes: {
      watching: 'Watching for new successful payments.', initializing: 'Verifying saved login and environment.',
      auth_required: 'Run pancake login in your terminal.', recovering: 'Connection unavailable. Retrying without advancing payment history.',
      cli_missing: 'Install Pancake CLI and Node.js, then reconnect.', cli_incompatible: 'Update Pancake CLI, then reconnect.',
      environment_unverified: 'The server did not verify the environment. Payment monitoring is paused.',
      sleeping: 'Taking a nap. Payments will be checked after wake.', stopped: 'Payment monitoring is stopped.',
    },
    checked: time => `Last check completed at ${time}`,
    success: count => `${count} successful ${count === 1 ? 'payment' : 'payments'} ✨`, unavailable: count => `${count} successful ${count === 1 ? 'payment' : 'payments'} · amount unavailable ✨`,
  },
};

/** Localizes sanitized connector state without displaying arbitrary server text. */
export function stateNote(state: PetState, language: Language): string {
  const t = messages[language];
  if (state.status === 'initializing' && state.message.startsWith('Building')) return t.baseline;
  if (state.status === 'watching' && state.message.includes('does not yet allow')) return t.amountsUnavailable;
  if (state.status === 'recovering' && state.message.startsWith('Payment checks are rate limited.')) return t.rateLimited;
  return t.notes[state.status];
}

export function operationNote(operation: PetOperation, language: Language): string {
  const t = messages[language];
  if (operation.status === 'pending') return t.verifying;
  if (operation.status === 'success') return t.switched;
  if (operation.message.startsWith('RSA')) return t.rsa;
  return t.switchFailed;
}
