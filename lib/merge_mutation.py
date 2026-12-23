import json, os
mutation = "mutation($p:ID!,$s:GitObjectID!){%s(input:{pullRequestId:$p,mergeMethod:SQUASH,expectedHeadOid:$s}){clientMutationId}}"
for name in ("enablePullRequestAutoMerge", "mergePullRequest"):
    with open(os.environ["BODY"] + "." + name, "w") as f:
        json.dump({"query": mutation % name, "variables": {"p": os.environ["PR_ID"], "s": os.environ["SHA"]}}, f)
