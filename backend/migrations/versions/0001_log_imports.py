"""Persistent single-source sessions and their signal catalog."""

import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "log_imports",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("filename", sa.String, nullable=False),
        sa.Column("origin", sa.String, nullable=False),
        sa.Column("created_at", sa.String, nullable=False),
        sa.Column("size_bytes", sa.Integer, nullable=False),
        sa.Column("sha256", sa.String, nullable=False),
        sa.Column("status", sa.String, nullable=False),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("sample_count", sa.Integer, nullable=False, server_default="0"),
        sa.Column("signal_count", sa.Integer, nullable=False, server_default="0"),
        sa.Column("first_time_us", sa.BigInteger),
        sa.Column("last_time_us", sa.BigInteger),
        sa.Column("warnings", sa.JSON, nullable=False),
        sa.Column("message", sa.String),
        sa.Column("cancel_requested", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.UniqueConstraint("sha256", "origin", name="uq_import_content_origin"),
    )
    op.create_index("ix_import_status", "log_imports", ["status"])
    op.create_table(
        "log_signals",
        sa.Column(
            "session_id",
            sa.String,
            sa.ForeignKey("log_imports.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("name", sa.String, nullable=False),
        sa.Column("data_type", sa.String, nullable=False),
        sa.Column("unit", sa.String),
        sa.Column("sample_count", sa.Integer, nullable=False),
        sa.Column("first_time_us", sa.BigInteger),
        sa.Column("last_time_us", sa.BigInteger),
    )


def downgrade() -> None:
    op.drop_table("log_signals")
    op.drop_index("ix_import_status", table_name="log_imports")
    op.drop_table("log_imports")
