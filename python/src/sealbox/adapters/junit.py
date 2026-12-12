from __future__ import annotations

from xml.etree import ElementTree as ET

from ..types import Gate


def junit(gate: Gate, suite: str = "sealbox") -> str:
    arms = gate.get("arms", [])
    failures = sum(1 for a in arms if a["decision"] in ("reject", "hold"))
    skipped = sum(1 for a in arms if a["decision"] == "running")
    root = ET.Element("testsuites", name=suite, tests=str(len(arms)), failures=str(failures), skipped=str(skipped))
    node = ET.SubElement(root, "testsuite", name=f"{suite}.{gate['change']}", tests=str(len(arms)), failures=str(failures), skipped=str(skipped))
    for a in arms:
        case = ET.SubElement(node, "testcase", classname=f"{suite}.{gate['change']}", name=f"{a['name']} ({a['arm']})")
        text = "\n".join(a.get("reasons", []))
        if a["decision"] in ("reject", "hold"):
            ET.SubElement(case, "failure", message=f"{a['decision']}: {a['reasons'][0] if a.get('reasons') else a['decision']}").text = text
        elif a["decision"] == "running":
            ET.SubElement(case, "skipped", message="still collecting evidence")
        elif text:
            ET.SubElement(case, "system-out").text = text
    props = ET.SubElement(node, "properties")
    ET.SubElement(props, "property", name="verdict", value=gate["verdict"])
    ET.SubElement(props, "property", name="url", value=gate.get("url", ""))
    ET.indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"
