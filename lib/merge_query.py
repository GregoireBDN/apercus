import json, os
print(json.dumps({
    "query": "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){id headRefOid state isDraft}}}",
    "variables": {"o": os.environ["OWNER"], "r": os.environ["NAME"], "n": int(os.environ["N"])},
}))
