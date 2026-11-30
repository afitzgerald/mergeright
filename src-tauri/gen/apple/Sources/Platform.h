#include <stdbool.h>
#include <stdint.h>

void mergeright_ios_refresh(uint64_t generation, void (*completion)(uint64_t generation, bool success));
void mergeright_ios_expire_refresh(uint64_t generation);
void mergeright_ios_flush(uint64_t generation, void (*completion)(uint64_t generation, bool success));
void mergeright_ios_link(const char *url);
void mergeright_ios_adopt_scene(void *scene);
void mergeright_ios_became_active(void);
void mergeright_ios_resigned_active(void);
void mergeright_ios_set_suspended(bool suspended);
void mergeright_ios_set_low_power(bool low_power);
