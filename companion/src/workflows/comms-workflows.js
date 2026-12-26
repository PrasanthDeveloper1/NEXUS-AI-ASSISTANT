'use strict';

/**
 * Email, Teams & Messaging Workflows (Stage 5)
 *
 * Uses Outlook Desktop COM, WhatsApp (`whatsapp://send`), and Microsoft Teams
 * (`ms-teams:/l/chat/...`) protocol handlers cleanly, while always requiring user
 * confirmation before irreversible outbound sends.
 */

const fs = require('fs');

function matchCommsIntent(clean) {
  if (/^(?:check|read|list|show)\s+(?:my\s+)?(?:unread\s+)?(?:outlook\s+)?(?:emails?|inbox|mail)(?:\s+in\s+outlook)?$/i.test(clean)) {
    return { id: 'outlook_inbox', category: 'comms', title: 'Check Outlook inbox', modify: false, confirm: false, firm: false, params: {} };
  }
  if (/^(?:check|show|what\s+are)\s+(?:my\s+)?(?:meetings|calendar(?:\s+events)?)(?:\s+today)?$/i.test(clean)) {
    return { id: 'outlook_calendar', category: 'comms', title: 'Check today Outlook calendar', modify: false, confirm: false, firm: false, params: {} };
  }

  const draftEmail = clean.match(/^(?:draft|compose|write|prepare)\s+(?:an?\s+)?email\s+to\s+([^\s,;]+@[^\s,;]+|[a-z0-9 ._+-]{2,40})(?:\s+(?:with\s+)?subject\s+["']?([^"']+?)["']?)?(?:\s+(?:saying|body|about)\s+["']?(.+?)["']?)?(?:\s+attach(?:ing)?\s+(.+))?$/i);
  if (draftEmail) {
    return {
      id: 'email_draft',
      category: 'comms',
      title: `Draft email to ${draftEmail[1].trim()}`,
      modify: true,
      confirm: false,
      firm: false,
      params: {
        to: draftEmail[1].trim(),
        subject: (draftEmail[2] || 'Message from NEXUS').trim(),
        body: (draftEmail[3] || '').trim(),
        attachRef: (draftEmail[4] || (/\battach\b/i.test(clean) ? 'lastFile' : '')).trim()
      }
    };
  }

  const waMatch = clean.match(/^(?:open\s+)?whatsapp\s+(?:message|chat)\s+(?:with\s+|to\s+)?(\+?\d{7,15}|[a-z0-9 ._ -]{2,35})(?:\s+saying\s+["']?(.+?)["']?)?$/i)
    || clean.match(/^(?:message|text)\s+(.+?)\s+on\s+whatsapp(?:\s+saying\s+["']?(.+?)["']?)?$/i);
  if (waMatch) {
    const target = waMatch[1].trim();
    const text = (waMatch[2] || '').trim();
    return {
      id: 'whatsapp_deep',
      category: 'comms',
      title: `Prepare WhatsApp message to ${target}`,
      modify: true,
      confirm: !!text,
      firm: false,
      detail: text ? `Pre-fills WhatsApp chat to ${target}: "${text.slice(0, 80)}" (never auto-sends without confirmation).` : undefined,
      params: { target, text }
    };
  }

  const teamsMatch = clean.match(/^(?:open\s+)?(?:microsoft\s+)?teams\s+chat\s+(?:with\s+)?(.+)$/i);
  if (teamsMatch) {
    return {
      id: 'teams_chat',
      category: 'comms',
      title: `Open Teams chat with ${teamsMatch[1].trim()}`,
      modify: false,
      confirm: false,
      firm: false,
      params: { user: teamsMatch[1].trim() }
    };
  }

  return null;
}

async function runCommsWorkflow(match, { defaultPs, execFn, shell, workingMemory, extensionBridge }) {
  const p = match.params || {};

  if (match.id === 'outlook_inbox') {
    const r = await defaultPs(
      "try { $ol = New-Object -ComObject Outlook.Application; $ns = $ol.GetNamespace('MAPI'); $in = $ns.GetDefaultFolder(6); " +
      "$items = @($in.Items | Sort-Object ReceivedTime -Descending | Select-Object -First 6 SenderName,Subject,UnRead); " +
      "$items | ConvertTo-Json -Compress } catch { 'UNAVAILABLE' }",
      {}, 10000, execFn
    );
    if (r.stdout && r.stdout !== 'UNAVAILABLE') {
      try {
        const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
        return { ok: true, message: arr.length ? arr.map((m) => `${m.UnRead ? '[Unread] ' : ''}${m.SenderName}: ${m.Subject}`).join('\n') : 'Inbox is empty.' };
      } catch (_) {}
    }
    if (extensionBridge && extensionBridge.isConnected()) {
      await extensionBridge.tabsAct({ action: 'open', url: 'https://mail.google.com' });
      return { ok: true, message: 'Outlook COM not configured; opened Gmail in Chrome via Extension Bridge.' };
    }
    return { ok: false, message: 'Microsoft Outlook Desktop is not configured on this PC.' };
  }

  if (match.id === 'outlook_calendar') {
    const r = await defaultPs(
      "try { $ol = New-Object -ComObject Outlook.Application; $ns = $ol.GetNamespace('MAPI'); $cal = $ns.GetDefaultFolder(9); " +
      "$today = (Get-Date).Date; $tom = $today.AddDays(1); " +
      "$items = @($cal.Items | Where-Object { $_.Start -ge $today -and $_.Start -lt $tom } | Select-Object -First 8 Subject,Start); " +
      "if (-not $items.Count) { 'NONE' } else { $items | ConvertTo-Json -Compress } } catch { 'UNAVAILABLE' }",
      {}, 10000, execFn
    );
    if (r.stdout === 'NONE') return { ok: true, message: 'No Outlook meetings scheduled for today.' };
    if (r.stdout && r.stdout !== 'UNAVAILABLE') {
      try {
        const arr = [].concat(JSON.parse(r.stdout || '[]')).filter(Boolean);
        return { ok: true, message: arr.map((e) => `${e.Subject} (${e.Start})`).join('\n') };
      } catch (_) {}
    }
    return { ok: false, message: 'Outlook calendar COM is unavailable on this PC.' };
  }

  if (match.id === 'email_draft') {
    let attachPath = '';
    if (p.attachRef === 'lastFile' && workingMemory && workingMemory.get().lastFile) {
      attachPath = workingMemory.get().lastFile;
    } else if (p.attachRef && fs.existsSync(p.attachRef)) {
      attachPath = p.attachRef;
    }
    const r = await defaultPs(
      "try { $ol = New-Object -ComObject Outlook.Application; $m = $ol.CreateItem(0); " +
      "$m.To = $env:NUS_TO; $m.Subject = $env:NUS_SUBJ; $m.Body = $env:NUS_BODY; " +
      "if ($env:NUS_ATT -and (Test-Path $env:NUS_ATT)) { $m.Attachments.Add($env:NUS_ATT) | Out-Null }; " +
      "$m.Display(); 'DRAFTED' } catch { 'UNAVAILABLE' }",
      { NUS_TO: p.to, NUS_SUBJ: p.subject, NUS_BODY: p.body || '', NUS_ATT: attachPath }, 10000, execFn
    );
    if (workingMemory) workingMemory.record({ lastContact: p.to });
    if (r.stdout === 'DRAFTED') {
      return { ok: true, message: `Opened email draft to ${p.to}${attachPath ? ` with attachment ${attachPath}` : ''}. Review and click Send when ready.` };
    }
    const mailto = `mailto:${encodeURIComponent(p.to)}?subject=${encodeURIComponent(p.subject)}&body=${encodeURIComponent(p.body || '')}`;
    if (shell && typeof shell.openExternal === 'function') await shell.openExternal(mailto);
    return { ok: true, message: `Opened default mail composer for ${p.to}.` };
  }

  if (match.id === 'whatsapp_deep') {
    const cleanNum = p.target.replace(/[^\d+]/g, '');
    if (workingMemory) workingMemory.record({ lastContact: p.target });
    if (/^\+?\d{7,15}$/.test(cleanNum)) {
      const uri = `whatsapp://send?phone=${encodeURIComponent(cleanNum)}&text=${encodeURIComponent(p.text || '')}`;
      if (shell && typeof shell.openExternal === 'function') await shell.openExternal(uri);
      else await execFn('cmd.exe', ['/c', 'start', '', uri]);
      return { ok: true, message: `Prepared WhatsApp chat for ${cleanNum}. Press Enter/Send to confirm.` };
    }
    return { ok: false, message: `Opened contact lookup needed for "${p.target}" (include phone digits or use WhatsApp Desktop UI search).` };
  }

  if (match.id === 'teams_chat') {
    const uri = `ms-teams:/l/chat/0/0?users=${encodeURIComponent(p.user)}`;
    if (workingMemory) workingMemory.record({ lastContact: p.user });
    if (shell && typeof shell.openExternal === 'function') await shell.openExternal(uri);
    else await execFn('cmd.exe', ['/c', 'start', '', uri]);
    return { ok: true, message: `Opened Microsoft Teams chat link for ${p.user}.` };
  }

  return null;
}

module.exports = {
  matchCommsIntent,
  runCommsWorkflow
};
