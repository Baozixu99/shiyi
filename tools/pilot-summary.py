"""Summarize voluntary, coded Shiyi classroom trials offline. See docs/pilot.md."""
import argparse
import csv
import json
import re
from datetime import date
from pathlib import Path


STAGES = ("pre", "post", "d7")
ORDERS = ("SA", "SB", "RA", "RB")
TASKS = ("capture", "review", "toolbox", "other")
FIELDS = ["code", "kind", "consent", "first", "start"] + [
    f"{stage}_{text}" for stage in STAGES for text in "AB"
]
COUNTS = set("""days reviewedCards answers daysActive scheduledFirstAnswers
    scheduledFirstGood remembered uncertain forgotten practiceAnswers cards mastered""".split())


def read_json(path):
    if path.is_symlink() or path.stat().st_size > 8192:
        raise ValueError("仅接收普通的小型 JSON 导出文件")
    obj = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(obj, dict):
        raise ValueError("导出文件格式错误")
    return obj


def is_valid_study(stats, start, days):
    if set(stats) != COUNTS | {"schema", "from", "to"} or stats["schema"] != "shiyi-study-1":
        return False
    if any(type(stats[k]) is not int or not 0 <= stats[k] <= 2**53 - 1 for k in COUNTS):
        return False
    answers, active, cards = stats["answers"], stats["daysActive"], stats["reviewedCards"]
    first, good = stats["scheduledFirstAnswers"], stats["scheduledFirstGood"]
    scheduled = answers - stats["practiceAnswers"]
    return (
        stats["days"] == days and stats["from"] == start.isoformat()
        and (date.fromisoformat(stats["to"]) - start).days == days - 1
        and answers == stats["remembered"] + stats["uncertain"] + stats["forgotten"]
        and active <= min(days, answers) and cards <= answers
        and bool(active) == bool(cards) == bool(answers)
        and stats["mastered"] <= stats["cards"]
        and bool(first) == bool(scheduled)
        and good <= min(first, stats["remembered"])
        and first - good <= answers - stats["remembered"]
        and first <= min(scheduled, active * cards)
    )


def is_valid_feedback(obj):
    return (set(obj) == {"task", "rating", "completed"} and obj["task"] in TASKS
            and type(obj["completed"]) is bool
            and type(obj["rating"]) is int and 1 <= obj["rating"] <= 5)


def read_rows(folder):
    with (folder / "pilot.csv").open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f, strict=True)
        if reader.fieldnames != FIELDS:
            raise ValueError("表头与 --template 不一致")
        grouped = {}
        for row in reader:
            if None in row or None in row.values() or not re.fullmatch("[0-9A-Z]{8}", row["code"]):
                raise ValueError(f"第 {reader.line_num} 行列数或试用码错误")
            if row["kind"] not in ("pilot", "demo") or row["consent"] not in ("yes", "no", "withdrawn"):
                raise ValueError(f"第 {reader.line_num} 行未标明来源和同意状态")
            grouped.setdefault(row["code"], []).append((reader.line_num, row))
    for records in grouped.values():
        # Non-consent applies even if an older enrolled row still exists.
        if any(r["consent"] != "yes" or r["kind"] != "pilot" for _, r in records):
            continue
        line, row = records[0]
        if any(r != row for _, r in records):
            raise ValueError(f"第 {line} 行存在同码冲突，请核实后保留一条")
        yield line, row


def ratio(a, b):
    return round(a / b, 4) if b else None


def paired(pairs):
    n = len(pairs)
    s, r = sum(a for a, _ in pairs), sum(b for _, b in pairs)
    return {"n": n, "shiyiMean": ratio(s, n), "rereadMean": ratio(r, n),
            "meanDifference": ratio(s - r, n)}


def summarize(folder, days=7):
    if days not in (7, 30):
        raise ValueError("统计期需为 7 或 30 天")
    allocation = dict.fromkeys(ORDERS, 0)
    outcomes = {stage: [] for stage in (*STAGES, "d7GainFromPre")}
    studies, feedback = [], []
    for line, row in read_rows(folder):
        first = row["first"]
        if first not in ORDERS or any(row[k] not in ("", "0", "1", "2", "3", "4") for k in FIELDS[5:]):
            raise ValueError(f"第 {line} 行分配或分数错误")
        allocation[first] += 1
        # 'first' encodes both the first method and its material.
        s, r = ("A", "B") if first in ("SA", "RB") else ("B", "A")
        scores = {}
        for stage in STAGES:
            a, b = row[stage + "_" + s], row[stage + "_" + r]
            if a and b:
                scores[stage] = (int(a), int(b))
                outcomes[stage].append(scores[stage])
        if "pre" in scores and "d7" in scores:
            outcomes["d7GainFromPre"].append(tuple(
                d - p for d, p in zip(scores["d7"], scores["pre"])
            ))
        try:
            start = date.fromisoformat(row["start"])
            if row["start"] != start.isoformat():
                raise ValueError
            study = folder / (row["code"] + ".study.json")
            form = folder / (row["code"] + ".feedback.json")
            if study.exists():
                stats = read_json(study)
                if not is_valid_study(stats, start, days):
                    raise ValueError
                studies.append(stats)
            if form.exists():
                obj = read_json(form)
                if not is_valid_feedback(obj):
                    raise ValueError
                feedback.append(obj)
        except (OSError, ValueError, TypeError, RecursionError) as err:
            raise ValueError(f"第 {line} 行日期、统计窗口或 JSON 不符合导出格式") from err
    n = sum(allocation.values())
    totals = {k: sum(x[k] for x in studies) for k in (
        "daysActive", "answers", "practiceAnswers", "scheduledFirstAnswers", "scheduledFirstGood"
    )}
    by_task = {}
    for task in TASKS:
        group = [x for x in feedback if x["task"] == task]
        done = sum(x["completed"] for x in group)
        by_task[task] = {"n": len(group), "completed": done, "completion": ratio(done, len(group)),
                         "meanRating": ratio(sum(x["rating"] for x in group), len(group))}
    return {
        "participants": n, "allocation": allocation,
        "d7MissingPairs": n - len(outcomes["d7"]),
        "objectiveRecall": {k: paired(v) for k, v in outcomes.items()},
        "selfReport": {"n": len(studies), "days": days, **totals,
                       "firstGoodRate": ratio(totals["scheduledFirstGood"], totals["scheduledFirstAnswers"])},
        "feedback": {"n": len(feedback), "byTask": by_task},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="仅处理自愿试用的本地汇总，详见 docs/pilot.md")
    parser.add_argument("folder", type=Path, nargs="?")
    parser.add_argument("--days", type=int, default=7, choices=(7, 30))
    parser.add_argument("--template", action="store_true", help="输出空白 CSV 表头")
    args = parser.parse_args()
    if args.template:
        print(",".join(FIELDS))
    elif args.folder is None:
        parser.error("请指定含 pilot.csv 的目录")
    else:
        try:
            print(json.dumps(summarize(args.folder, args.days), indent=2))
        except (OSError, csv.Error, UnicodeError):
            parser.error("无法读取 pilot.csv，请检查目录和 UTF-8 编码")
        except ValueError as exc:
            parser.error(str(exc))
