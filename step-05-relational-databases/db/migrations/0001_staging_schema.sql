-- Migration 0001: a separate schema for the messy, un-normalized spreadsheet data.
-- The real (normalized) tables will live in the default "public" schema.
CREATE SCHEMA IF NOT EXISTS staging;
