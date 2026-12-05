// IT Support Helper: a signed launcher so macOS shows a real name instead of "bash".
// It runs only the helper script the MDM installed in a root-owned folder, nothing else.
#include <unistd.h>
#include <stdio.h>

int main(void) {
  const char *script = "/Library/Application Support/VITHelper/vit-helper.sh";
  execl("/bin/bash", "bash", script, (char *)NULL);
  perror("IT Support Helper: could not start the helper");
  return 1;
}
