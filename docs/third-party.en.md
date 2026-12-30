# Bundled Software

[日本語](./third-party.md) | English

Run `pnpm run sbom` to generate a CycloneDX software bill of materials (SBOM). See [license-policy.json](../license-policy.json) for permitted licenses and the reasons for exceptions.

- **Included** — npm dependencies (including transitive dependencies and packages for other operating systems and CPUs), container images, and components obtained outside npm (draw.io, pg_bigm, Gitleaks rules, icon paths, and embedding models). Development-only dependencies are flagged.
- **Excluded** — OS packages inside container images, signatures, and supplier information. For each image, the SBOM lists its name, version, and digest.
- The interface uses icon paths from [Lucide](https://lucide.dev) (ISC), including some derived from Feather (MIT). See [LICENSE.lucide](../apps/web/components/ui/LICENSE.lucide).
- For the authors and licenses of logos on tags, see **Icon credits** in the app.

Prebuilt images include license texts for npm packages and code copied from outside npm in `/licenses/THIRD-PARTY-NOTICES.txt`. Source code for unmodified components that require source disclosure is available below.

- libvips and its dependencies (LGPL-3.0, etc.; used for image processing and dynamically linked): https://github.com/lovell/sharp-libvips
- Debian packages of base images (GPL, etc.): https://snapshot.debian.org/ (versions can be determined via `dpkg -l` inside the image)

The note editor uses [draw.io](https://github.com/jgraph/drawio) (Apache License 2.0) for diagrams. The build fetches the public source and bundles it with its license (`LICENSE`). You may not use the bundled shapes and icons in Atlassian products or on the Atlassian Marketplace. This restriction does not apply to diagrams you create. The upstream README recommends the paid edition for production, but the license does not prohibit production use. We checked this in December 2026. This is not legal advice.
