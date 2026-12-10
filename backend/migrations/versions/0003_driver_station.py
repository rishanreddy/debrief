"""Driver Station sessions: several source files, a start time, summary facts, signal sources."""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing sessions are WPILOG logs with one file, so each new column has a safe default.
    op.add_column(
        "log_imports", sa.Column("format", sa.String, nullable=False, server_default="wpilog")
    )
    op.add_column(
        "log_imports", sa.Column("files", sa.JSON, nullable=False, server_default=sa.text("'[]'"))
    )
    op.add_column("log_imports", sa.Column("started_at", sa.String))
    op.add_column("log_imports", sa.Column("summary", sa.JSON))
    op.add_column("log_signals", sa.Column("source", sa.String))


def downgrade() -> None:
    with op.batch_alter_table("log_signals") as batch:
        batch.drop_column("source")
    with op.batch_alter_table("log_imports") as batch:
        for column in ("summary", "started_at", "files", "format"):
            batch.drop_column(column)
