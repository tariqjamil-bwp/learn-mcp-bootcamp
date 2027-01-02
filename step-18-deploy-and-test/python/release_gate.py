"""Python twin of the step 18 release rules (study copy, git-ignored, not deployed).

gate            : evals/grade.ts  gate()      - may this release go to production?
queue_kind      : src/events.ts / imports.ts  - which handler gets a queue, by the SHAPE of its name
shared_state    : test/release.test.ts        - what do staging and production share? (it must be nothing)
rollout_split   : RELEASE.md                  - the percentages of a gradual rollout
"""

STATEFUL_KEYS = ("name", "base_url", "d1", "kv", "hyperdrive", "workflows", "queues")


def gate(results, min_pass_rate):
    """results: list of "pass" | "fail" | "error". An error counts AGAINST the release."""
    if not results:
        return False, 0.0, "no eval results, so the release is blocked"
    rate = results.count("pass") / len(results)
    if rate >= min_pass_rate:
        return True, rate, f"pass rate {rate:.1%} is at or above the minimum {min_pass_rate:.1%}"
    return False, rate, f"pass rate {rate:.1%} is BELOW the minimum {min_pass_rate:.1%}: release blocked"


def queue_kind(name):
    """'events', 'imports', or 'unknown' - plus whether it is a dead-letter queue."""
    kind = "events" if name.startswith("order-events-") else "imports" if name.startswith("order-imports-") else "unknown"
    return kind, name.endswith("-dlq")


def resources(env):
    """Flatten one environment's wrangler config (a dict) into {kind: set(names)}."""
    queues = {q["queue"] for q in env["queues"]["producers"]}
    for consumer in env["queues"]["consumers"]:
        queues.add(consumer["queue"])
        if consumer.get("dead_letter_queue"):
            queues.add(consumer["dead_letter_queue"])
    return {
        "name": {env["name"]},
        "base_url": {env["vars"]["BASE_URL"]},
        "d1": {x for d in env["d1_databases"] for x in (d["database_name"], d["database_id"])},
        "kv": {k["id"] for k in env["kv_namespaces"]},
        "hyperdrive": {h["id"] for h in env["hyperdrive"]},
        "workflows": {w["name"] for w in env["workflows"]},
        "queues": queues,
    }


def shared_state(production, staging):
    """Anything both environments use. An empty dict means they are properly separate."""
    a, b = resources(production), resources(staging)
    return {kind: a[kind] & b[kind] for kind in STATEFUL_KEYS if a[kind] & b[kind]}


def rollout_split(new_id, old_id, percent):
    """The `wrangler versions deploy` arguments for sending `percent` % of traffic to the new version."""
    if not 0 < percent <= 100:
        raise ValueError("percent must be 1 to 100")
    return [f"{new_id}@{percent}%"] if percent == 100 else [f"{new_id}@{percent}%", f"{old_id}@{100 - percent}%"]
