#!/usr/bin/env python3
"""Builds and verifies every output in every drawing mode with a finished bglyph binary.

Each rule of examples/06-all-sixteen.json is tried in a project of its own and then all of them in one
font: validate, inspect, build (TTF and WOFF2), verify, and a preview of the word typed in one go and of
its parts drawn one by one. Prints one line per project and exits with 1 when anything is wrong.
"""
import argparse
import concurrent.futures
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parent.parent / "examples"
SAMPLE = EXAMPLES / "06-all-sixteen.json"


def run(binary, *args):
    """Runs one command and returns its JSON report. Anything but exit code 0 is an error."""
    done = subprocess.run([binary, "--lang", "en", *args, "--json"], capture_output=True, timeout=300)
    text = done.stdout.decode("utf-8")
    if done.returncode != 0:
        raise AssertionError(f"{args[0]} exited with {done.returncode}: {text[-1200:]}{done.stderr.decode('utf-8', 'replace')[-400:]}")
    report = json.loads(text)
    assert report["ok"] is True, f"{args[0]}: ok is not true"
    return report


def mode_of(rule):
    return rule["output"].get("composition", {}).get("mode", "standard")


def expect(condition, message):
    if not condition:
        raise AssertionError(message)


def check_qr(rule, check):
    expect(check["expected"] == rule["output"]["value"], "the expected text differs from the project")
    expect(check["status"] == "readable", f"QR status is {check['status']}")
    composed = mode_of(rule) != "standard"
    for reading in check["readings"]:
        if reading["px"] not in (256, 512):
            continue
        keys = ["ttfJoined", "woff2Joined"] + (["ttfSplit", "woff2Split"] if composed else [])
        for key in keys:
            expect(reading.get(key) is True, f"not read at {reading['px']} px ({key})")
    alone = [part["kind"] for part in check["partialInputs"] if part["reads"]]
    expect(not alone, f"incomplete input can be read: {alone}")


def try_project(binary, folder, project, pictures):
    name = project["font"]["family"]
    path = folder / f"{name}.json"
    path.write_text(json.dumps(project, ensure_ascii=False, indent=2), encoding="utf-8")
    dist = folder / "dist" / name
    run(binary, "validate", str(path))
    plans = {plan["ruleId"]: plan for plan in run(binary, "inspect", str(path))["data"]["rulePlans"]}
    for rule in project["rules"]:
        plan = plans[rule["id"]]
        expect(plan["outputKind"] == rule["output"]["type"], f"{rule['id']}: outputKind is {plan['outputKind']}")
        expect(plan["drawingMode"] == mode_of(rule), f"{rule['id']}: drawingMode is {plan['drawingMode']}")
        if mode_of(rule) == "overlay":
            wanted = "partition" if rule["output"]["type"] == "qr" else "halftone"
            expect(plan["overlayAlgorithm"] == wanted, f"{rule['id']}: overlayAlgorithm is {plan['overlayAlgorithm']}")
    run(binary, "build", str(path), "--format", "ttf,woff2", "--out", str(dist))
    data = run(binary, "verify", str(path), "--out", str(dist))["data"]

    composed = [rule for rule in project["rules"] if mode_of(rule) != "standard"]
    codes = [rule for rule in project["rules"] if rule["output"]["type"] == "qr"]
    expect(data["rulesVerifiedCount"] == len(project["rules"]), "not every rule was verified")
    expect(data["ttfWoff2ShapingEqual"] is True and data["licensePreserved"] is True, "TTF, WOFF2, or license differs")
    expect(len(data["compositionChecks"]) == len(composed), "wrong number of composition checks")
    expect(len(data["qrChecks"]) == len(codes), "wrong number of QR checks")
    for check in data["compositionChecks"]:
        for key in ("splitTtfWoff2Equal", "ligaOffRestoresBase", "renderedEffectVerified"):
            expect(check[key] is True, f"{check['ruleId']}: {key} is not true")
    checks = {check["ruleId"]: check for check in data["qrChecks"]}
    for rule in codes:
        check_qr(rule, checks[rule["id"]])

    if len(project["rules"]) == 1:
        rule = project["rules"][0]
        ink = rule["output"].get("composition", {}).get("inkColor")
        look = ["--size", "256", "--bg", ink or "#FFFFFF"]
        parts = rule["output"].get("composition", {}).get("segments", [rule["input"]])
        run(binary, "preview", str(path), "--text", rule["input"], "--run-mode", "natural", *look,
            "--out", str(pictures / f"{name}-joined.png"))
        run(binary, "preview", str(path), "--text", rule["input"], "--segments-json",
            json.dumps(parts, ensure_ascii=False), *look, "--out", str(pictures / f"{name}-split.png"))
    return data, checks


def sizes_read(check, key):
    return " ".join(str(r["px"]) for r in check["readings"] if r.get(key) is True) or "none"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", help="path of the bglyph binary")
    parser.add_argument("--pictures", help="folder for a picture of every combination")
    parser.add_argument("--summary", help="Markdown file to append a table to")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")

    binary = str(Path(args.binary).resolve())
    sample = json.loads(SAMPLE.read_text(encoding="utf-8"))
    combinations = {(rule["output"]["type"], mode_of(rule)) for rule in sample["rules"]}
    expect(len(combinations) == 16 == len(sample["rules"]), "the sample must hold every combination once")
    projects = []
    for rule in sample["rules"]:
        single = copy.deepcopy(sample)
        single["font"]["family"] = rule["id"]
        single["rules"] = [rule]
        projects.append(single)
    everything = copy.deepcopy(sample)
    everything["font"]["family"] = "all-sixteen"
    projects.append(everything)

    rows, failed = [], 0
    with tempfile.TemporaryDirectory(prefix="bglyph-modes-") as work:
        folder = Path(work)
        shutil.copytree(EXAMPLES / "assets", folder / "assets")
        pictures = Path(args.pictures).resolve() if args.pictures else folder / "pictures"
        pictures.mkdir(parents=True, exist_ok=True)
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as pool:
            jobs = [pool.submit(try_project, binary, folder, project, pictures) for project in projects]
            for project, job in zip(projects, jobs):
                name = project["font"]["family"]
                try:
                    data, checks = job.result()
                except Exception as error:  # every project is reported, whatever went wrong in one of them
                    failed += 1
                    print(f"FAIL {name}: {error}")
                    rows.append((name, "**failed**", "", ""))
                    continue
                reading = "; ".join(
                    f"joined {sizes_read(check, 'ttfJoined')} / split {sizes_read(check, 'ttfSplit')}"
                    if check["drawingMode"] != "standard" else f"joined {sizes_read(check, 'ttfJoined')}"
                    for check in checks.values()
                ) if len(checks) == 1 else (f"{len(checks)} codes read" if checks else "")
                rows.append((name, "pass", str(len(data["compositionChecks"])), reading))
                print(f"PASS {name}: {len(data['compositionChecks'])} composition, {len(checks)} QR {reading}")

    if args.summary:
        lines = ["", "### Outputs × drawing modes", "", "| Project | Result | Composition checks | QR code read at (px) |", "|---|---|---|---|"]
        lines += [f"| {' | '.join(row)} |" for row in rows]
        with open(args.summary, "a", encoding="utf-8") as out:
            out.write("\n".join(lines) + "\n")
    print(f"{len(projects) - failed} of {len(projects)} projects passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
