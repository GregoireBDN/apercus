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
    return int(line[5]), line[3] == "1", int(line[4])


keep = {name: [] for name in plans}
order = []
room = int(os.environ["MAX_RUNNING"]) - (int(os.environ["MAX_PREVIEWS"]) - slots)


def give(group, limit):
    global room
    for _, name, line in sorted(group, key=lambda item: item[0], reverse=True):
        if room > 0 and len(order) < limit:
            keep[name].append(line)
            order.append((name, line[0]))
            room -= 1


every = [(rank(line), name, line) for name in plans for line in plans[name]]
# What the owner asked for always gets a place, the latest ask first, up to
# the server's ceiling.
give([item for item in every if int(item[2][5])], room)
# Those that start by themselves share MAX_PREVIEWS places between them: one
# per project first, for its best pull request, then the best of the rest.
alone = [item for item in every if not int(item[2][5])]
best, later = [], []
for name in plans:
    mine = sorted((item for item in alone if item[1] == name), key=lambda item: item[0], reverse=True)
    best += mine[:1]
    later += mine[1:]
chosen = sorted(best, key=lambda item: item[0], reverse=True)[: max(slots, 0)]
chosen += sorted(later, key=lambda item: item[0], reverse=True)[: max(slots - len(chosen), 0)]
# One that already runs stays, whatever the owner started beside it; a new
# one starts only under MAX_PREVIEWS in all.
give([item for item in chosen if item[2][2] == "keep"], room + len(order))
give([item for item in chosen if item[2][2] != "keep"], slots)
# The ceiling reached: the one that would give its place to the next ask.
with open(os.path.join(root, ".last.tmp"), "w") as f:
    if room <= 0 and order:
        f.write("%s %s\n" % order[-1])
os.replace(os.path.join(root, ".last.tmp"), os.path.join(root, ".last"))
for name, lines in keep.items():
    with open(os.path.join(root, name, ".keep"), "w") as f:
        f.writelines(" ".join(line) + "\n" for line in lines)
