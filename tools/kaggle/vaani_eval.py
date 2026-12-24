"""Runs AURASENSAI's voice-cleaning engine on the Datathon@IndoML 2026 validation set, on Kaggle.

The audio never leaves Kaggle: this script reads the attached dataset, runs the same code
the device server uses (server/audio.mjs from the public repository, RNNoise), and writes
only numbers to /kaggle/working/vaani_eval_summary.json.

Attach a dataset that holds the official validation folders (syntheticNoiseAudio,
syntheticCleanRefAudio, validationMetadata.json) and enable internet.
"""
import json
import os
import shutil
import statistics
import subprocess
import tarfile
import urllib.request
from collections import defaultdict
from pathlib import Path

REPO = "https://github.com/syehsyoh-dokling/aurasensai-app.git"
WORK = Path("/kaggle/working")
EVAL = WORK / "eval"


def find_dir(name):
    for p in Path("/kaggle/input").rglob(name):
        if p.is_dir():
            return p
    raise SystemExit(f"{name} not found under /kaggle/input")


def node_binary():
    found = shutil.which("node")
    if found:
        return Path(found).parent
    url = "https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-x64.tar.xz"
    archive = WORK / "node.tar.xz"
    urllib.request.urlretrieve(url, archive)
    with tarfile.open(archive) as tar:
        tar.extractall(WORK)
    archive.unlink()
    return WORK / "node-v22.11.0-linux-x64" / "bin"


def run(cmd, cwd=None, env=None):
    print("$", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=cwd, env=env, check=True)


noisy = find_dir("syntheticNoiseAudio")
clean = find_dir("syntheticCleanRefAudio")
print("noisy:", noisy, "| clean:", clean, flush=True)

bin_dir = node_binary()
env = dict(os.environ, PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
run(["node", "--version"], env=env)

run(["git", "clone", "--depth", "1", REPO, WORK / "repo"])
commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=WORK / "repo", capture_output=True, text=True).stdout.strip()
(EVAL / "server").mkdir(parents=True, exist_ok=True)
(EVAL / "tools").mkdir(parents=True, exist_ok=True)
shutil.copy2(WORK / "repo" / "server" / "audio.mjs", EVAL / "server")
shutil.copy2(WORK / "repo" / "tools" / "evaluate-pairs.mjs", EVAL / "tools")
(EVAL / "package.json").write_text('{"name":"eval","private":true,"type":"module"}')
run(["npm", "install", "--no-audit", "--no-fund", "@jitsi/rnnoise-wasm@0.2.1"], cwd=EVAL, env=env)

# The bare denoiser, the shipped guard setting, and two neighbours, side by side.
SETTINGS = {"guard off": "off", "guard 0.1-0.3 (default)": "0.1,0.3", "guard 0.2-0.5": "0.2,0.5", "guard 0.3-0.6": "0.3,0.6"}
jobs = {}
for label, value in SETTINGS.items():
    out = WORK / f"pairs_{len(jobs)}.json"
    jobs[label] = (out, subprocess.Popen(["node", "tools/evaluate-pairs.mjs", str(noisy), str(clean), str(out)],
                                         cwd=EVAL, env=dict(env, AURA_GUARD=value)))
results = {}
for label, (out, process) in jobs.items():
    if process.wait() != 0:
        raise SystemExit(f"scoring failed for {label}")
    results[label] = json.loads(out.read_text())
    out.unlink()


def stats(rows):
    g = [r["after"] - r["before"] for r in rows]
    return {
        "clips": len(rows),
        "before_mean": round(statistics.mean(r["before"] for r in rows), 2),
        "after_mean": round(statistics.mean(r["after"] for r in rows), 2),
        "gain_mean": round(statistics.mean(g), 2),
        "gain_median": round(statistics.median(g), 2),
        "improved_share": round(sum(x > 0 for x in g) / len(g), 3),
        "worse_by_1dB_share": round(sum(x < -1 for x in g) / len(g), 3),
    }


first = next(iter(results.values()))
summary = {"commit": commit, "skipped": first["skipped"], "audio_seconds": first["seconds"], "settings": {}}

# By how noisy the clip was to begin with.
bands = [("below 0 dB", -1e9, 0), ("0 to 5 dB", 0, 5), ("5 to 10 dB", 5, 10), ("10 to 15 dB", 10, 15), ("15 dB and up", 15, 1e9)]

# By noise category, when the metadata says which one each clip has.
by_id = {}
meta_path = next(Path("/kaggle/input").rglob("validationMetadata.json"), None)
if meta_path:
    meta = json.loads(meta_path.read_text(encoding="utf-8", errors="replace"))
    rows = meta if isinstance(meta, list) else list(meta.values())
    for r in rows:
        if isinstance(r, dict):
            name = str(r.get("segmentFileName") or r.get("clip_id") or r.get("id") or "")
            by_id[name[:-4] if name.lower().endswith(".wav") else name] = r



def categories(record):
    found = set()
    value = record.get("NoiseCategory")
    if isinstance(value, list):
        found.update(str(v) for v in value)
    elif isinstance(value, str) and value:
        found.add(value)
    for event in record.get("NoiseSubCategoryTimeStamp") or []:
        if isinstance(event, dict) and event.get("category"):
            found.add(str(event["category"]))
    return found


for label, result in results.items():
    clips = result["clips"]
    entry = {"ms_per_second_of_audio": result["msPerSecond"], "all": stats(clips)}
    entry["by_input_si_sdr"] = {name: stats(rows) for name, lo, hi in bands
                                if (rows := [c for c in clips if lo <= c["before"] < hi])}
    groups = defaultdict(list)
    for c in clips:
        for cat in categories(by_id.get(c["id"], {})):
            groups[cat].append(c)
    entry["by_noise_category"] = {cat: stats(rows) for cat, rows in sorted(groups.items()) if len(rows) >= 5}
    summary["settings"][label] = entry

(WORK / "vaani_eval_summary.json").write_text(json.dumps(summary, indent=1))
print(json.dumps(summary, indent=1))

# Leave only numbers behind: no audio, no clone, no per-clip file names.
shutil.rmtree(WORK / "repo", ignore_errors=True)
shutil.rmtree(EVAL, ignore_errors=True)
shutil.rmtree(WORK / "node-v22.11.0-linux-x64", ignore_errors=True)
