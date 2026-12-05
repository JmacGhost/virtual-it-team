// IT Support Helper: a signed launcher so macOS shows a real name instead of "bash".
// It runs only the helper script the MDM installed in a root-owned folder, nothing else.
// It starts bash as a child and waits (rather than replacing itself), so macOS keeps treating
// IT Support Helper as the app responsible for the helper, e.g. in the Screen Recording prompts.
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>

extern char **environ;

int main(void) {
  char *argv[] = { "bash", "/Library/Application Support/VITHelper/vit-helper.sh", NULL };
  pid_t pid;
  int status = 0;
  if (posix_spawn(&pid, "/bin/bash", NULL, NULL, argv, environ) != 0) { perror("IT Support Helper: could not start the helper"); return 1; }
  while (waitpid(pid, &status, 0) < 0) {}
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
