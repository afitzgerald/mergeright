cask "mergeright" do
  version "0.2.22"
  sha256 "cc0a27d311ba197c45885aebda45364959da7ef9c7ad7008cc6d299fbe26995b"

  url "https://github.com/afitzgerald/mergeright/releases/download/mac-v0.2.22/MergeRight-0.2.22-arm64.zip"
  name "MergeRight"
  desc "Ranked inbox for GitHub pull requests"
  homepage "https://github.com/afitzgerald/mergeright"

  depends_on arch: :arm64
  depends_on macos: :golden_gate
  container type: :zip

  app "MergeRight.app"

  uninstall quit: "com.fitzgeraldweb.mergeright"
end
