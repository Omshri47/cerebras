"""Cerebras Cloud integration for generating topic task suggestions."""

import json
import os
import re


class CerebrasServiceError(RuntimeError):
    """Raised when an AI suggestion cannot be generated or parsed."""


def suggest_tasks(topic_title, topic_description="", existing_tasks=None):
    """Ask Cerebras for a short, practical list of task titles."""
    api_key = os.getenv("CEREBRAS_API_KEY")
    if not api_key:
        raise CerebrasServiceError("Add CEREBRAS_API_KEY to your environment to enable AI suggestions.")

    try:
        from cerebras.cloud.sdk import Cerebras
    except ImportError as exc:
        raise CerebrasServiceError("The Cerebras Cloud SDK is not installed. Install requirements.txt first.") from exc

    model = os.getenv("CEREBRAS_MODEL", "llama3.1-8b")
    already_planned = ", ".join(existing_tasks or []) or "none"
    prompt = (
        "Create 4 to 6 concise, actionable subtasks for a project topic. "
        "Return only a JSON array of strings, with no markdown. Avoid duplicates of existing tasks.\n"
        f"Topic: {topic_title}\nDescription: {topic_description or 'Not provided'}\n"
        f"Existing tasks: {already_planned}"
    )
    try:
        client = Cerebras(api_key=api_key)
        response = client.chat.completions.create(
            model=model,
            messages=[
                {"role": "system", "content": "You are a clear, practical project planning assistant."},
                {"role": "user", "content": prompt},
            ],
            temperature=0.4,
            max_tokens=400,
        )
        content = response.choices[0].message.content or "[]"
    except Exception as exc:  # SDK/network errors are surfaced as a safe API message.
        raise CerebrasServiceError("Cerebras could not generate suggestions right now. Please try again.") from exc

    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", content.strip(), flags=re.IGNORECASE)
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise CerebrasServiceError("Cerebras returned an unexpected response. Please try again.") from exc
    if not isinstance(parsed, list):
        raise CerebrasServiceError("Cerebras returned an unexpected response. Please try again.")
    suggestions = [item.strip() for item in parsed if isinstance(item, str) and item.strip()]
    return suggestions[:8]
