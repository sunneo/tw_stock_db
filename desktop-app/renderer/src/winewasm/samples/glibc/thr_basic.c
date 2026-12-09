#include <pthread.h>
#include <stdio.h>

/* G3-1 樣本：三個執行緒各自用 mutex 把計數器加 1000 次，最後 condvar 通知；主執行緒 join 並加總回傳值。
   輸出是確定性的：counter=3000 ready=3 sum=60。 */
static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
static int counter = 0, ready = 0;

static void *worker(void *arg) {
  int id = *(int *)arg;
  for (int i = 0; i < 1000; i++) {
    pthread_mutex_lock(&m);
    counter++;
    pthread_mutex_unlock(&m);
  }
  pthread_mutex_lock(&m);
  ready++;
  pthread_cond_signal(&cv);
  pthread_mutex_unlock(&m);
  return (void *)(long)(id * 10);
}

int main(void) {
  pthread_t th[3];
  int ids[3] = {1, 2, 3};
  for (int i = 0; i < 3; i++)
    if (pthread_create(&th[i], NULL, worker, &ids[i]) != 0) { printf("create failed\n"); return 2; }
  pthread_mutex_lock(&m);
  while (ready < 3) pthread_cond_wait(&cv, &m);
  pthread_mutex_unlock(&m);
  long sum = 0;
  for (int i = 0; i < 3; i++) {
    void *rv;
    pthread_join(th[i], &rv);
    sum += (long)rv;
  }
  printf("counter=%d ready=%d sum=%ld\n", counter, ready, sum);
  return 0;
}
