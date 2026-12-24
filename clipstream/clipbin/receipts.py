"""Optional submission provenance. No media, prompt text or workflow inputs are stored here."""


def submission_owner(data):
    pid, receipt = data.get("prompt_id"), data.get("director_receipt")
    if (isinstance(pid, str) and len(pid) == 36 and isinstance(receipt, str)
            and len(receipt) == 32 and all(c in "0123456789abcdef" for c in receipt)):
        return {"prompt_id": pid, "receipt": receipt}
    return None


def record_stage_owner(card, plan):
    stage = plan["stage"]
    owners = {}
    # Replacing the second pass invalidates both earlier refinements and the
    # complete two-pass result. A separately archived draft still belongs to its job.
    prior = card.get("director_prompts")
    if stage == "second" and isinstance(prior, dict) and prior.get("first"):
        owners["first"] = prior["first"]
    if plan.get("director_prompt"):
        owners[stage] = plan["director_prompt"]
    if owners:
        card["director_prompts"] = owners
    else:
        card.pop("director_prompts", None)
