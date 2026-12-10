"""Immutable configurations and reports, durable analysis jobs, and AI metadata."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "robot_revisions",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("session_id", sa.String, sa.ForeignKey("log_imports.id", ondelete="CASCADE")),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("data", sa.JSON, nullable=False),
    )
    op.create_table(
        "ai_connections",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("data", sa.JSON, nullable=False),
    )
    op.create_table(
        "oauth_attempts",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("data", sa.JSON, nullable=False),
    )
    op.create_table(
        "analysis_jobs",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("session_id", sa.String, sa.ForeignKey("log_imports.id", ondelete="CASCADE")),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("idempotency_key", sa.String, nullable=False),
        sa.Column("request_hash", sa.String, nullable=False),
        sa.Column("request", sa.JSON, nullable=False),
        sa.Column("status", sa.String, nullable=False),
        sa.Column("stage", sa.String, nullable=False),
        sa.Column("completed_chunks", sa.Integer, nullable=False, server_default="0"),
        sa.Column("total_chunks", sa.Integer, nullable=False, server_default="0"),
        sa.Column("report_id", sa.String),
        sa.Column("message", sa.String),
        sa.Column("cancel_requested", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.UniqueConstraint("session_id", "idempotency_key"),
    )
    op.create_index("ix_analysis_status", "analysis_jobs", ["status"])
    op.create_table(
        "analysis_reports",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("session_id", sa.String, sa.ForeignKey("log_imports.id", ondelete="CASCADE")),
        sa.Column("job_id", sa.String, nullable=False, unique=True),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("data", sa.JSON, nullable=False),
    )
    op.create_table(
        "analysis_chunks",
        sa.Column("key", sa.String, primary_key=True),
        sa.Column("session_id", sa.String, sa.ForeignKey("log_imports.id", ondelete="CASCADE")),
        sa.Column("data", sa.JSON, nullable=False),
    )
    op.create_table(
        "finding_reviews",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("report_id", sa.String, sa.ForeignKey("analysis_reports.id", ondelete="CASCADE")),
        sa.Column("data", sa.JSON, nullable=False),
    )


def downgrade() -> None:
    for table in (
        "finding_reviews",
        "analysis_chunks",
        "analysis_reports",
        "analysis_jobs",
        "oauth_attempts",
        "ai_connections",
        "robot_revisions",
    ):
        op.drop_table(table)
