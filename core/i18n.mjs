// Jev Tripwire · block messages in English and Korean.
// Resolution order: JEV_TRIPWIRE_LANG -> LC_ALL / LC_MESSAGES / LANG -> "en".

export function resolveLang(explicit) {
  const raw = String(explicit || process.env.JEV_TRIPWIRE_LANG || "").trim().toLowerCase();
  if (raw.startsWith("ko")) return "ko";
  if (raw.startsWith("en")) return "en";
  const envLang = String(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "").trim().toLowerCase();
  if (envLang.startsWith("ko")) return "ko";
  return "en";
}

const STRINGS = {
  en: {
    killSwitchBlock: "jev-tripwire (kill switch) — only a human may disable jev-tripwire directly in a terminal. Agents cannot turn it off.",
    forbiddenDeleteBlock: "jev-tripwire (forbidden target: {target}) — filesystem root, home, outside-project paths, or unexpanded variables cannot be confirmed away by an agent. Ask the user to run it directly.",
    irreversibleBlock: "jev-tripwire (irreversible command: {what}) — first show the exact target (ls, git status, git log, SELECT count). Then re-run with this command last and the marker at the very end: `# jev-tripwire:confirmed {target}`. The marker confirms only the command it follows, so run any other command before it.",
    unknownTargetBlock: "jev-tripwire (irreversible command: {what}) — the target cannot be determined. Name the exact targets in the command before confirming.",
    heavyBlock: "jev-tripwire (one heavy job per machine) — already running: pid {pid} `{cmd}`. Wait for it or queue via `jev-tripwire heavy run -- <cmd>`.",
    heavyScanBlock: "jev-tripwire (one heavy job per machine) — the process list could not be read, so a running heavy job cannot be ruled out. Queue it via `jev-tripwire heavy run -- <cmd>`.",
    guardTimeoutBlock: "jev-tripwire — the guard did not finish checking this command in time, so it is blocked. Run it again, or split it into simpler commands.",
    heavyLockBlock: "jev-tripwire (one heavy job per machine) — {path} holds entries jev-tripwire did not write (or is a link), so it is left alone and no heavy job can start. Check it, then remove it yourself.",
    heavyTimeout: "[jev-tripwire] timed out waiting for the other heavy job to finish.",
    heavyQueued: "[jev-tripwire] queued: waiting for {owner} to finish.",
  },
  ko: {
    killSwitchBlock: "jev-tripwire(끄기 스위치) — jev-tripwire를 끄는 일은 사람이 직접 터미널에서 합니다. 에이전트는 끌 수 없습니다. 필요하면 사용자에게 이유와 함께 요청하세요.",
    forbiddenDeleteBlock: "jev-tripwire(지울 수 없는 대상: {target}) — 파일 시스템 루트·홈 폴더·프로젝트 밖·알 수 없는 변수는 확인 표시로도 지울 수 없습니다. 꼭 필요하면 사용자가 직접 터미널에서 하게 하세요.",
    irreversibleBlock: "jev-tripwire(되돌릴 수 없는 명령: {what}) — 먼저 대상을 보여 주세요(ls, git log, git status, SELECT count 등). 그다음 이 명령을 맨 마지막에 두고 맨 끝에 `# jev-tripwire:confirmed {target}`처럼 대상을 그대로 적어 다시 실행하세요. 확인 표시는 바로 앞 명령 하나와 그 대상에만 적용됩니다. 다른 명령은 그 앞에 쓰세요.",
    unknownTargetBlock: "jev-tripwire(되돌릴 수 없는 명령: {what}) — 대상을 확인할 수 없습니다. 명령에 정확한 대상을 적은 뒤 확인하세요.",
    heavyBlock: "jev-tripwire(무거운 작업은 기기당 하나) — 이미 돌고 있습니다: pid {pid} `{cmd}`. 끝날 때까지 기다리거나(`jev-tripwire heavy run -- <명령>`은 줄 서서 기다립니다) 다른 기기에서 실행하세요.",
    heavyScanBlock: "jev-tripwire(무거운 작업은 기기당 하나) — 프로세스 목록을 읽지 못해 돌고 있는 무거운 작업이 없는지 알 수 없습니다. `jev-tripwire heavy run -- <명령>`으로 줄 서서 실행하세요.",
    guardTimeoutBlock: "jev-tripwire — 가드가 이 명령을 제때 다 확인하지 못해 막았습니다. 다시 실행하거나 더 단순한 명령으로 나눠 실행하세요.",
    heavyLockBlock: "jev-tripwire(무거운 작업은 기기당 하나) — {path} 에 jev-tripwire가 쓰지 않은 항목(또는 링크)이 있어 건드리지 않았고, 무거운 작업을 시작할 수 없습니다. 확인한 뒤 직접 지우세요.",
    heavyTimeout: "[jev-tripwire] 기다리다 시간 초과. 다른 무거운 작업이 아직 돌고 있습니다.",
    heavyQueued: "[jev-tripwire] 줄 서는 중: {owner} 이 끝나면 시작합니다.",
  },
};

export function t(key, vars = {}, lang = resolveLang()) {
  const l = resolveLang(lang);
  const tmpl = (STRINGS[l] && STRINGS[l][key]) || STRINGS.en[key] || key;
  return tmpl.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ""));
}
