"""The numbers of the benchmark.

  python benchmark/score.py              the published numbers, from results.csv
  python benchmark/score.py <folder>     scores the answers that run.mjs saved in <folder> and writes <folder>/results.csv

The score is the one of Firecrawl's own scrape-evals: each page comes with a short text that a person picked as its core.
Markdown marks are taken off the answer, and the stretch of the answer that is as long as that text and holds most of its
words is compared with it (F1, 1.0 is perfect). A page that failed counts with whatever text it brought, for every reader.
A page counts as read when the site gave it without an error and its text holds none of the words of a block page.
"""
import csv, json, os, random, re, statistics, sys

HERE = os.path.dirname(os.path.abspath(__file__))
READERS = ("firecrawl", "backup", "alone")
BLOCK_PAGE = ("attention required", "cloudflare", "verify you are a human", "access denied", "bot detection", "datadome",
              "akamai bot manager", "imperva", "sucuri website firewall")
NAMES = {"firecrawl": "Firecrawl", "backup": "Exyle Crawler, Firecrawl as backup", "alone": "Exyle Crawler on its own"}


def words(text):
    return re.findall(r"\d+/\d+|[\w'-]+", (text or "").lower())


def plain(markdown, keep_code):
    text = markdown or ""
    if keep_code:
        text = re.sub(r"```[\w-]*", "\n", text).replace("`", "")
    for pattern, new, flags in (
        (r"```[\s\S]*?```", " ", 0),  # scrape-evals leaves out code blocks
        (r"`[^`]+`", " ", 0),
        (r"!\[([^\]]*)\]\([^)]*\)", r"\1", 0),
        (r"\[([^\]]+)\]\([^)]*\)", r"\1", 0),
        (r"^[#>\-\*\+\s]+", "", re.MULTILINE),
        (r"[*_]{1,3}([^*_]+)[*_]{1,3}", r"\1", 0),
        (r"\|", " ", 0),
    ):
        text = re.sub(pattern, new, text, flags=flags)
    return text


def f1(answer, truth):
    """The best stretch has the most words of the truth; among equals, the fewest others."""
    answer, truth = words(answer), words(truth)
    if not answer or not truth:
        return 0.0
    wanted, size = set(truth), len(truth)
    count, hits, best = {}, 0, (0.0, 0.0)
    for i, word in enumerate(answer):
        count[word] = count.get(word, 0) + 1
        hits += count[word] == 1 and word in wanted
        if i >= size:
            old = answer[i - size]
            count[old] -= 1
            if not count[old]:
                del count[old]
                hits -= old in wanted
        if i >= size - 1 or i == len(answer) - 1:
            recall, precision = hits / len(wanted), hits / len(count)
            if recall > best[0] or (abs(recall - best[0]) < 1e-9 and precision > best[1]):
                best = (recall, precision)
    recall, precision = best
    return 2 * precision * recall / (precision + recall) if precision + recall else 0.0


def was_read(got):
    return got["result"] in ("read", "read by Firecrawl") and bool(got["markdown"]) and not any(w in got["markdown"].lower() for w in BLOCK_PAGE)


def score(folder):
    """One row for each page, in the order of the published results."""
    with open(os.path.join(HERE, "results.csv"), encoding="utf8", newline="") as file:
        place = {row["id"]: i for i, row in enumerate(csv.DictReader(file))}
    rows = []
    for name in sorted((n for n in os.listdir(folder) if re.fullmatch(r"\d+\.json", n)), key=lambda n: (place.get(n[:-5], len(place)), int(n[:-5]))):
        with open(os.path.join(folder, name), encoding="utf8") as file:
            page = json.load(file)
        row = {"id": page["id"], "url": page["url"]}
        for reader in READERS:
            got = page.get(reader)
            row[reader + "_f1"] = "" if got is None else round(f1(plain(got["markdown"], False), page["truth_text"]), 6)
            row[reader + "_f1_with_code"] = "" if got is None else round(f1(plain(got["markdown"], True), page["truth_text"]), 6)
            row[reader + "_result"] = "" if got is None else got["result"]
            row[reader + "_read"] = "" if got is None else int(was_read(got))
            row[reader + "_seconds"] = "" if got is None else round(got["ms"] / 1000, 2)
        row["firecrawl_credits"] = "" if page.get("firecrawl") is None else page["firecrawl"]["credits"]
        row["backup_credits"] = "" if page.get("backup") is None else page["backup"]["credits"]
        rows.append(row)
    return rows


def margin(differences, draws=10000):
    """The mean and the 95% margin of the difference per page, by drawing the pages again and again."""
    chance = random.Random(1)
    means = sorted(statistics.mean(chance.choices(differences, k=len(differences))) for _ in range(draws))
    return statistics.mean(differences), means[int(0.025 * draws)], means[int(0.975 * draws)]


def report(rows):
    number = lambda row, name: float(row[name] or 0)
    share = lambda values, part: sorted(values)[int(part * len(values))]
    measured = [r for r in READERS if all(row[r + "_f1"] != "" for row in rows)]
    print(f"{len(rows)} pages\n{'':<36} score  read  refused  credits  seconds: half the pages / nine in ten / average")
    for reader in measured:
        seconds = [number(row, reader + "_seconds") for row in rows]
        credits = sum(number(row, reader + "_credits") for row in rows) if reader != "alone" else 0
        refused = sum(row[reader + "_result"] in ("refused", "not supported") for row in rows)
        read = sum(number(row, reader + "_read") for row in rows)
        print(f"{NAMES[reader]:<36} {statistics.mean(number(row, reader + '_f1') for row in rows):.3f}  {read:>4.0f}  {refused:>7}  {credits:>7.0f}"
              f"  {share(seconds, .5):.1f} / {share(seconds, .9):.1f} / {statistics.mean(seconds):.1f}")
    if "firecrawl" not in measured:
        return
    checks = (
        ("as the rules say", rows, "_f1"),
        ("only pages that let both in", [row for row in rows if row["alone_result"] != "refused" and row["firecrawl_result"] not in ("refused", "not supported")], "_f1"),
        ("strict: code blocks count, without the site Firecrawl does not support", [row for row in rows if row["firecrawl_result"] != "not supported"], "_f1_with_code"),
    )
    print("\nDifference to Firecrawl per page, with its 95% margin")
    for name, some, column in checks:
        print(f"  {name}, {len(some)} pages")
        for reader in measured:
            if reader != "firecrawl":
                mean, low, high = margin([number(row, reader + column) - number(row, "firecrawl" + column) for row in some])
                print(f"    {NAMES[reader]:<36} {mean:+.3f}  ({low:+.3f} to {high:+.3f})")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        rows = score(sys.argv[1])
        with open(os.path.join(sys.argv[1], "results.csv"), "w", encoding="utf8", newline="") as file:
            table = csv.DictWriter(file, fieldnames=list(rows[0]), lineterminator="\n")
            table.writeheader()
            table.writerows(rows)
    with open(os.path.join(sys.argv[1] if len(sys.argv) > 1 else HERE, "results.csv"), encoding="utf8", newline="") as file:
        report(list(csv.DictReader(file)))
