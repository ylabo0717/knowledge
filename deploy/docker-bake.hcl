# knowledge のイメージ 4 つをまとめて作る。リポジトリの直下で動かす。
#
#   docker buildx bake -f deploy/docker-bake.hcl --load   手元の Docker に :dev で作る（deploy/compose.yaml がそのまま使う）
#
# リリースのときは .github/workflows/release.yml が VERSION と TAG を渡し、レジストリーに置く

variable "VERSION" {
  default = "dev"
}

# リリースでは、検査に通るまで正式な版のタグを付けないよう、候補の名前（1.2.0-candidate）を渡す
variable "TAG" {
  default = VERSION
}

group "default" {
  targets = ["api", "worker", "web", "postgres"]
}

target "app" {
  name = service
  matrix = {
    service = ["api", "worker", "web"]
  }
  dockerfile = "deploy/Dockerfile"
  target     = service
  args       = { VERSION = VERSION }
  tags       = ["ghcr.io/ylabo0717/knowledge-${service}:${TAG}"]
  labels     = labels()
}

# pg_bigm を足した PostgreSQL
target "postgres" {
  context = "docker/postgres"
  tags    = ["ghcr.io/ylabo0717/knowledge-postgres:${TAG}"]
  labels  = labels()
}

# GitHub は source のラベルで、イメージをリポジトリに結びつける
function "labels" {
  params = []
  result = {
    "org.opencontainers.image.source"  = "https://github.com/ylabo0717/knowledge"
    "org.opencontainers.image.version" = VERSION
  }
}
