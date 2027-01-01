"""sum.py <out>: the medians of a trial, and whether both ways of reading name the same functions."""
import collections, json, statistics, sys

out = sys.argv[1]
wall = collections.defaultdict(list)
for line in open(f"{out}/wall.txt"):
    row = json.loads(line[5:])
    wall[row["variant"]].append(row["wall"] / 1000)
cost = collections.defaultdict(lambda: collections.defaultdict(list))
reads = collections.defaultdict(list)
for line in open(f"{out}/cost.jsonl"):
    row = json.loads(line)
    cost[row["variant"]][row["file"]].append(row["cpu"])
    reads[row["variant"]].append((row["reads"], row["readCost"]))
base = cost["off"]
for variant, files in cost.items():
    both = [f for f in files if f in base]
    mine = sum(statistics.median(files[f]) for f in both) / 1000
    plain = sum(statistics.median(base[f]) for f in both) / 1000
    each = statistics.median(statistics.median(files[f]) / statistics.median(base[f]) for f in both)
    n = len(reads[variant])
    print("COST", json.dumps({
        "variant": variant, "files": len(both), "rounds": len(wall[variant]),
        "cpuSeconds": round(mine, 1), "againstOff": round(mine / plain, 3), "medianFile": round(each, 3),
        "wallMedian": round(statistics.median(wall[variant]), 1),
        "wall": [round(x, 1) for x in wall[variant]],
        "reads": round(sum(r for r, _ in reads[variant]) / n, 2),
        "readMs": round(sum(c for _, c in reads[variant]) / n, 1)}))


def named(variant):
    """Every function any round of a file named, and those every round named."""
    some, every = {}, {}
    for line in open(f"{out}/names-{variant}.jsonl"):
        row = json.loads(line)
        now = {f"{url} {name}" for url, names in row["own"] for name in names}
        some[row["file"]] = some.get(row["file"], set()) | now
        every[row["file"]] = every.get(row["file"], now) & now
    return some, every


on_some, on_every = named("on")
early_some, early_every = named("early")
lost = {f: on_every[f] - early_some.get(f, set()) for f in on_every}
new = {f: early_every[f] - on_some.get(f, set()) for f in early_every}
print("NAMES", json.dumps({
    "files": len(on_every), "functions": sum(map(len, on_every.values())),
    "namedByEveryOnceReadButNoEarly": sum(map(len, lost.values())),
    "namedByEveryEarlyButNoOnceRead": sum(map(len, new.values())),
    "examples": [x for s in [*lost.values(), *new.values()] for x in sorted(s)][:10]}))
