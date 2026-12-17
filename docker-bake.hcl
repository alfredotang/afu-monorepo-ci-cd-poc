# Image definitions for every app. CI builds one target per affected app:
#   VERSION=v1.2.0-staging1 REGISTRY=ghcr.io/<owner>/<repo> docker buildx bake user-portal --push
# The app must be built first (pnpm exec nx build <app>): the image only copies dist/apps/<app>.
variable "VERSION" { default = "dev" }
variable "REGISTRY" { default = "local" }
variable "SOURCE" { default = "" }

target "app" {
  name       = app
  matrix     = { app = ["user-portal", "supervisor-portal"] }
  context    = "."
  dockerfile = "docker/app.dockerfile"
  platforms  = ["linux/amd64"]
  args       = { APP = app, APP_VERSION = VERSION }
  tags       = ["${REGISTRY}/${app}:${VERSION}"]
  labels     = { "org.opencontainers.image.source" = SOURCE }
}

group "default" { targets = ["user-portal", "supervisor-portal"] }
