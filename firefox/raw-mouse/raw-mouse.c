/* Raw mouse movement for games that lock the pointer (firefox/raw-mouse.js).
 *
 * The compositor sends two values with every locked movement: one with the
 * desktop's pointer acceleration and one without. Firefox on Wayland reads
 * only the first, multiplies it by the screen's scale and cuts it to whole
 * pixels, so slow movement gets lost. This library stands between Firefox and
 * libwayland for that one listener (zwp_relative_pointer_v1). When Still says
 * a page asked for raw movement, it hands Firefox the second value as whole
 * counts, keeps what is left over for the next event, and picks the number so
 * that Firefox's own arithmetic ends at exactly that count. Otherwise every
 * event passes through as it came.
 *
 * Still loads it into its main process only (LD_PRELOAD, taken back out of the
 * environment below, so no page process ever has it) and talks to it from
 * StillMouse.sys.mjs. Locks, events and those calls are all on the main thread.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define API __attribute__((visibility("default")))

struct wl_proxy;
typedef int32_t fixed; /* wl_fixed_t: 1/256 */
typedef void (*motion_fn)(void *, struct wl_proxy *, uint32_t, uint32_t, fixed, fixed, fixed, fixed);
struct listener { motion_fn motion; };

static int (*real_add)(struct wl_proxy *, void (**)(void), void *);
static const char *(*get_class)(struct wl_proxy *);
static uint32_t (*get_version)(struct wl_proxy *);
static pthread_once_t once = PTHREAD_ONCE_INIT;

static motion_fn firefox;       /* Firefox's own handler */
static struct wl_proxy *lock;   /* the lock we stand in for */
static int raw, next_raw;       /* this lock, the next one */
static double scale;            /* the window's, 0 while unknown */
static int64_t rest_x, rest_y;  /* 1/256 counts not handed on yet */

static void find(void) {
  /* By name: Firefox's own libmozwayland.so has empty stand-ins for these. */
  void *wayland = dlopen("libwayland-client.so.0", RTLD_LAZY);
  if (!wayland) return;
  *(void **)&get_class = dlsym(wayland, "wl_proxy_get_class");
  *(void **)&get_version = dlsym(wayland, "wl_proxy_get_version");
  *(void **)&real_add = dlsym(wayland, "wl_proxy_add_listener");
}

/* Takes the whole counts out of *rest and returns what Firefox must be given
 * so that (int)(value * scale) is that count: just above count / scale. */
static fixed whole(int64_t *rest) {
  int64_t count = *rest / 256;
  *rest -= count * 256;
  if (!count) return 0;
  int64_t size = (int64_t)((double)(count < 0 ? -count : count) * 256.0 / scale) + 1;
  return (fixed)(count < 0 ? -size : size);
}

static void motion(void *data, struct wl_proxy *proxy, uint32_t hi, uint32_t lo, fixed dx, fixed dy, fixed raw_x, fixed raw_y) {
  if (proxy == lock && raw && scale > 0) {
    rest_x += raw_x;
    rest_y += raw_y;
    dx = whole(&rest_x);
    dy = whole(&rest_y);
    if (!dx && !dy) return;
  }
  firefox(data, proxy, hi, lo, dx, dy, raw_x, raw_y);
}
static const struct listener ours = { motion };

static int add_listener(struct wl_proxy *proxy, void (**listener)(void), void *data) {
  pthread_once(&once, find);
  if (!real_add) return -1;
  if (!proxy || !listener || !get_class || !get_version || strcmp(get_class(proxy), "zwp_relative_pointer_v1"))
    return real_add(proxy, listener, data);
  motion_fn theirs = ((const struct listener *)listener)->motion;
  lock = NULL;
  rest_x = rest_y = 0;
  raw = next_raw;
  next_raw = 0;
  /* A newer protocol or a second kind of handler is not ours to touch. */
  if (get_version(proxy) != 1 || !theirs || (firefox && firefox != theirs)) return real_add(proxy, listener, data);
  firefox = theirs;
  int result = real_add(proxy, (void (**)(void))&ours, data);
  if (!result) lock = proxy;
  return result;
}
API int wl_proxy_add_listener(struct wl_proxy *, void (**)(void), void *) __attribute__((alias("add_listener")));

/* Is this library really in front of libwayland (preloaded, not opened later)? */
API int still_raw_mouse_ready(void) {
  pthread_once(&once, find);
  return real_add && get_class && get_version && dlsym(RTLD_DEFAULT, "wl_proxy_add_listener") == (void *)add_listener;
}

/* What the next lock starts with, so its very first movement is right. */
API void still_raw_mouse_next(int on, double window_scale) {
  next_raw = on && window_scale > 0;
  if (next_raw) scale = window_scale;
}

/* Changes the lock that is there. Returns whether it now gives raw movement. */
API int still_raw_mouse_now(int on, double window_scale) {
  if (window_scale > 0) scale = window_scale;
  on = on && lock && scale > 0;
  if (on != raw) rest_x = rest_y = 0;
  return raw = on;
}

/* The window moved to a screen with another scale. */
API void still_raw_mouse_scale(double window_scale) {
  if (window_scale > 0) scale = window_scale;
}

/* Out of the environment at once: nothing Firefox starts gets this library. */
__attribute__((constructor)) static void leave_environment(void) {
  const char *own = getenv("STILL_RAW_MOUSE"), *list = getenv("LD_PRELOAD");
  size_t length = own ? strlen(own) : 0;
  if (!length || !list || strncmp(list, own, length)) return;
  if (!list[length]) unsetenv("LD_PRELOAD");
  else if (list[length] == ':') {
    char *others = strdup(list + length + 1);
    if (others) setenv("LD_PRELOAD", others, 1);
    free(others);
  }
}
