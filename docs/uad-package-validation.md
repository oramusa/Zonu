# UAD 3.6 package and local XSD validation

Set UAD_SCHEMA_BUNDLE to the local official ZIP from
https://singlefamily.fanniemae.com/media/document/zip/uad-36-schema-zip-file
after reviewing the usage terms referenced inside its schema header. The archive is
not redistributed here. Install Python 3 and lxml in the backend runtime (tested
with lxml 6.1.1). The verifier accepts only the pinned SHA-256 in
backend/scripts/validate-uad-schema.py: GSE UAD 3.6.0 v1.3, 2024-08-05.
No schema or document is fetched by the validator; only pinned local imports
are allowed. A subprocess timeout and a 16 MiB local XML processing cap apply.

A confirmed XSD failure stops local scoring. An unavailable validator, unknown
bundle or timeout reports SCHEMA_NOT_VALIDATED and preserves existing mapping-only
analysis. This is not UCDP acceptance or Appendix H conditional rule validation.
GSE and FHA policy evaluation remains separate and unchanged.

Package findings do not infer missing references from unsupported fields. Image
references are compared with extracted files, case-sensitively, relative to the XML.
Checks cover ImageFileLocationIdentifier, not PDF internals or image byte validity.
Multiple PDFs are never selected as evidence. XML mapping still works when a
unique XML is present and package review findings are advisory.

Run the schema integration test with TEST_UAD_SCHEMA_BUNDLE pointing to the
same verified archive. No production environment configuration is changed here.
