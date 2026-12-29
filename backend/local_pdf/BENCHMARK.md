# AppraisalIQ Offline Form 1004 Benchmark V2

## Features

- Deterministic field accuracy measurement
- Critical field classification
- Blank versus zero verification
- Field-level error attribution
- Source page and bounding box verification
- Vendor-specific accuracy statistics
- SHA-256 duplicate PDF detection
- Development and holdout separation
- Provenance coverage statistics

## Usage

python cli.py /private/path/manifest.json --benchmark

## Safety

- Zero hosted AI calls
- Reports remain unscored
- Production parser unchanged
- Private PDFs and manifests remain outside Git

## Proposed acceptance targets

- Critical field accuracy: 100%
- Overall field accuracy: at least 99%
- Source page accuracy: 100%
- Unflagged critical errors: zero

## Limitations

- Bounding box tolerance: two PDF points
- SHA-256 detects byte-identical duplicates only
- Independent ground truth must be manually verified
- Independent vendor accuracy remains unverified
- Development PDF coverage: 894 measurable fields
- Automated regression tests: 57
