from __future__ import annotations

from ..types import ChangeView, Gate

WORDS = {"ship": "Ship", "reject": "Do not ship", "hold": "Not proven", "running": "Collecting evidence"}


def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


def _effect(rule: dict) -> str:
    low, high = rule["interval"]["low"], rule["interval"]["high"]
    return f"{rule['effect'] * 100:+.1f} pts ({low * 100:+.1f} to {high * 100:+.1f})"


def markdown(gate: Gate, view: ChangeView | None = None) -> str:
    lines = [f"### {WORDS.get(gate['verdict'], gate['verdict'])}", ""]
    if gate.get("url"):
        lines += [f"[Open the change]({gate['url']})", ""]
    lines += ["| Version | Decision | Why |", "| --- | --- | --- |"]
    for a in gate.get("arms", []):
        lines.append(f"| {_cell(a['name'])} | {WORDS.get(a['decision'], a['decision'])} | {_cell('; '.join(a.get('reasons', [])) or 'nothing decided yet')} |")
    if view:
        rows = [(a, r) for a in view["arms"] if a.get("verdict") for r in a["verdict"]["rules"]]
        if rows:
            lines += ["", "| Version | Rule | Samples | Change | Evidence |", "| --- | --- | --- | --- | --- |"]
            for a, r in rows:
                lines.append(f"| {_cell(a['name'])} | {_cell(r['key'])} | {r['n']} | {_effect(r)} | {r['eValue']:.3g} of {a['verdict']['threshold']:.3g} |")
    return "\n".join(lines) + "\n"
