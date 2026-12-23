# Shares the server's slots between the projects named as arguments: reads
# each one's .plan and writes its .keep, the lines that get a slot.
import os
import sys

root, slots = os.environ["ROOT"], int(os.environ["MAX_PREVIEWS"])
plans = {}
for name in sys.argv[1:]:
    try:
        with open(os.path.join(root, name, ".plan")) as f:
            lines = [line.split() for line in f if line.strip()]
    except OSError:
        continue
    if lines and lines[0][0] == "hold":
        # GitHub did not answer for it: its previews stay, and count.
        slots -= int(lines[0][1])
        continue
    plans[name] = lines


def rank(line):
    return line[3] == "1", int(line[4])


keep = {name: [] for name in plans}
# One slot per project first, for its best pull request.
rest = []
for name in sorted((n for n in plans if plans[n]), key=lambda n: rank(plans[n][0]), reverse=True):
    if slots > 0:
        keep[name].append(plans[name][0])
        slots -= 1
    rest += [(rank(line), name, line) for line in plans[name][1:]]
rest.sort(key=lambda item: item[0], reverse=True)
for _, name, line in rest[: max(slots, 0)]:
    keep[name].append(line)
for name, lines in keep.items():
    with open(os.path.join(root, name, ".keep"), "w") as f:
        f.writelines(" ".join(line) + "\n" for line in lines)
