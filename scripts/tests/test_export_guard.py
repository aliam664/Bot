"""The seed export must never touch tables holding user data or the AI knowledge base."""
from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import sync_from_supabase as sync  # noqa: E402


class ExportGuard(unittest.TestCase):
    def test_knowledge_and_assistant_tables_are_blocked(self):
        for table in ("uhm_ai_kb_inbox", "uhm_ai_kb_cards", "uhm_ai_kb_unanswered", "uhm_ai_keys", "uhm_ai_cache"):
            self.assertTrue(sync.NEVER_EXPORT.search(table), table)

    def test_seed_tables_are_allowed(self):
        for table, _ in sync.SEED_TABLES:
            self.assertFalse(sync.NEVER_EXPORT.search(table), table)


if __name__ == "__main__":
    unittest.main()
