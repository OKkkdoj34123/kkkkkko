import { runtimeCoordinator } from "../runtimeCoordinator.js";
/**
 * 营地挑战类任务
 * 包含: batchCampChallenge, batchCampChallengePet, batchCampClaimTasks
 */
import {
  applyError,
  applyFightResult,
  CAMP_ACTIONS,
  CAMP_DEFAULTS,
  createCampRun,
  errorBackoffMs,
  nextFightDelayMs,
  pickTarget,
} from "./campChallengePolicy.js";

/** 简单等待（毫秒）。 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 创建营地挑战类任务执行器
 * @param {object} deps - 依赖项
 * @returns {object} 任务函数集合
 */
export function createTasksCampChallenge(deps) {
  const {
    selectedTokens,
    tokens,
    tokenStatus,
    isRunning,
    shouldStop,
    ensureConnection,
    releaseConnectionSlot,
    tokenStore,
    addLog,
    message,
    currentRunningTokenId,
    loadSettings,
  } = deps;

  /**
   * 一键营地挑战
   */
  const batchCampChallenge = async () => {
    if (selectedTokens.value.length === 0) return;
    /** 本次需要补宠物挑战的账号（累计 10 负）。 */
    const petNeeded = [];
    isRunning.value = true;
    shouldStop.value = false;

    selectedTokens.value.forEach((id) => {
      tokenStatus.value[id] = "waiting";
    });

    const taskPromises = selectedTokens.value.map(async (tokenId) => {
      if (shouldStop.value) return;
      tokenStatus.value[tokenId] = "running";
      const token = tokens.value.find((t) => t.id === tokenId);
      try {
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `=== 开始营地挑战: ${token.name} ===`,
          type: "info",
        });
        await ensureConnection(tokenId);
        if (shouldStop.value) return;

        // 1. 获取我方阵容配置（参考 QuenchAnalysisCard.refreshHeroes）
        const [presetTeamResult, roleInfoResult] = await Promise.all([
          tokenStore.sendMessageWithPromise(
            tokenId,
            "presetteam_getinfo",
            {},
            5000,
          ),
          tokenStore.sendMessageWithPromise(
            tokenId,
            "role_getroleinfo",
            {},
            15000,
          ),
        ]);

        const lordWeaponId = roleInfoResult?.role?.lordWeaponId || 0;

        // 解析阵容数据，优先使用竞技场阵容
        const tokenSettings = loadSettings ? loadSettings(tokenId) : {};
        const formationId = String(tokenSettings?.arenaFormation || 1);
        const root =
          presetTeamResult?.presetTeamInfo?.presetTeamInfo ||
          presetTeamResult?.presetTeamInfo ||
          {};
        const teamInfoData =
          root[formationId]?.teamInfo || root["1"]?.teamInfo || {};

        const battleTeam = {};
        for (const [pos, hero] of Object.entries(teamInfoData)) {
          const hid = hero?.heroId ?? hero?.id;
          if (hid) {
            battleTeam[pos] = Number(hid);
          }
        }

        if (Object.keys(battleTeam).length === 0) {
          throw new Error(`无法获取阵容${formationId}数据`);
        }

        const teamSetParams = {
          lordWeaponId,
          petUId: "",
          battleTeam,
        };

        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 使用阵容${formationId}: ${Object.values(battleTeam).join(", ")}`,
          type: "info",
        });

        // 2. 获取营地信息和挑战目标
        const res = await tokenStore.sendMessageWithPromise(
          tokenId,
          "club_getinfo",
          {},
          8000,
        );

        // 检查今日挑战次数
        const now = new Date();
        const todayKey =
          String(now.getFullYear() % 100).padStart(2, "0") +
          String(now.getMonth() + 1).padStart(2, "0") +
          String(now.getDate()).padStart(2, "0");
        const siege = res?.siege || {};
        const attackMap = siege.attackMap || {};
        const todayAttack = attackMap[todayKey] || {};
        const attackCnt = todayAttack.attackCnt || 0;
        const maxAttacks = 10;

        if (attackCnt >= maxAttacks) {
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 今日挑战次数已达上限(${attackCnt}/${maxAttacks})`,
            type: "warning",
          });
          tokenStatus.value[tokenId] = "completed";
          return;
        }

        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 今日已挑战 ${attackCnt}/${maxAttacks} 次`,
          type: "info",
        });

        const oppoMap = res?.club?.oppoMap || {};
        const opponents = Object.entries(oppoMap).sort(
          ([a], [b]) => Number(a) - Number(b),
        );

        if (opponents.length === 0) {
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 没有可挑战的目标`,
            type: "warning",
          });
          tokenStatus.value[tokenId] = "completed";
          return;
        }

        // 3. 策略：最多 10 次、累计 3 胜即停、累计 10 负转宠物挑战
        const remainingAttacks = Math.max(
          0,
          Math.min(maxAttacks - attackCnt, CAMP_DEFAULTS.maxAttempts),
        );
        if (!remainingAttacks) {
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 今日剩余挑战次数为 0，跳过`,
            type: "warning",
          });
          tokenStatus.value[tokenId] = "completed";
          return;
        }
        const run = createCampRun({ maxAttempts: remainingAttacks });
        let attackCount = 0;

        // 收集所有未击败的防守者到一个池子
        const availableTargets = [];
        for (const [oppoKey, opponent] of opponents) {
          const defenders = opponent.defenders || {};
          for (const [nodeId, defender] of Object.entries(defenders)) {
            if (!defender.defeated) {
              availableTargets.push({
                oppoKey,
                opponentName: opponent.name,
                nodeId,
                defender,
              });
            }
          }
        }

        if (availableTargets.length === 0) {
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 所有目标均已击败或无可挑战目标`,
            type: "warning",
          });
          tokenStatus.value[tokenId] = "completed";
          return;
        }

        let lastFightAt = 0;
        while (!shouldStop.value && !run.done) {
          const target = pickTarget(availableTargets, run);
          if (!target) {
            addLog({
              time: new Date().toLocaleTimeString(),
              message: `${token.name} 已无可挑战目标，提前结束`,
              type: "warning",
            });
            break;
          }

          const { opponentName, nodeId, defender } = target;

          // 两场之间保持 3.5–5 秒（±20% 抖动），避免高频请求触发限流
          if (lastFightAt) {
            const gap = nextFightDelayMs();
            await wait(Math.max(0, gap - (Date.now() - lastFightAt)));
          }
          lastFightAt = Date.now();

          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 挑战目标(${run.attempts + 1}/${run.maxAttempts}): ${opponentName} - ${defender.name} (节点${nodeId})`,
            type: "info",
          });

          try {
            await tokenStore.sendMessageWithPromise(
              tokenId,
              "club_gettargetteam",
              { targetId: defender.roleId },
              5000,
            );

            const attackRes = await tokenStore.sendMessageWithPromise(
              tokenId,
              "club_attack",
              {
                nodeId: Number(nodeId),
                targetId: defender.roleId,
                challengeCnt: defender.challengeCnt || 0,
                failCnt: defender.failCnt || 0,
                useItem: false,
                teamSetParams,
              },
              8000,
            );

            const battleResult =
              attackRes?.battleData?.result?.accept?.ext?.curHP;
            const isWin = battleResult === 0;
            const rewardCount = attackRes?.reward?.length || 0;

            attackCount += 1;
            const step = applyFightResult(run, { win: isWin });
            if (isWin) defender.defeated = true;

            addLog({
              time: new Date().toLocaleTimeString(),
              message: `${token.name} ${isWin ? "胜利" : "失败"}: ${opponentName} - ${defender.name}${rewardCount > 0 ? ` (获得${rewardCount}个奖励)` : ""} · 进度 ${step.wins}胜${step.losses}负 (${step.attempts}/${run.maxAttempts})`,
              type: isWin ? "success" : "error",
            });

            if (step.action === CAMP_ACTIONS.PET) {
              addLog({
                time: new Date().toLocaleTimeString(),
                message: `${token.name} 累计 ${step.losses} 负且未达 ${run.winTarget} 胜，转入宠物挑战 ${CAMP_DEFAULTS.petRounds} 轮`,
                type: "warning",
              });
              break;
            }
            if (
              step.action === CAMP_ACTIONS.WIN_DONE ||
              step.action === CAMP_ACTIONS.ATTEMPTS_DONE
            )
              break;
          } catch (err) {
            // 异常不计胜负：退避重试，连续 3 次后跳过该账号（避免死循环刷接口）
            const next = applyError(run);
            if (next.action === CAMP_ACTIONS.RETRY) {
              const backoff = errorBackoffMs(next.errors);
              addLog({
                time: new Date().toLocaleTimeString(),
                message: `${token.name} 挑战 ${defender.name} 异常: ${err.message || "未知错误"}，${Math.round(backoff / 1000)}s 后重试(${next.errors}/${CAMP_DEFAULTS.maxErrorRetries})`,
                type: "warning",
              });
              await wait(backoff);
              continue;
            }
            addLog({
              time: new Date().toLocaleTimeString(),
              message: `${token.name} 连续 ${CAMP_DEFAULTS.maxErrorRetries} 次异常，跳过该账号`,
              type: "error",
            });
            break;
          }
        }

        if (run.petPending) petNeeded.push(tokenId);

        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 营地挑战完成：${run.wins}胜${run.losses}负，共 ${attackCount} 次${run.petPending ? "（已转宠物挑战）" : ""}`,
          type: "info",
        });

        tokenStatus.value[tokenId] = "completed";
      } catch (error) {
        console.error(error);
        tokenStatus.value[tokenId] = "failed";
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 营地挑战失败: ${error.message || "未知错误"}`,
          type: "error",
        });
      } finally {
        tokenStore.closeWebSocketConnection(tokenId);
        releaseConnectionSlot();
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 连接已关闭`,
          type: "info",
        });
      }
    });

    await Promise.all(taskPromises);
    isRunning.value = false;
    currentRunningTokenId.value = null;
    message.success("批量营地挑战结束");

    // 有账号累计 10 负 → 自动跑 3 轮宠物挑战（复用现有实现）
    if (petNeeded.length && !shouldStop.value) {
      addLog({
        time: new Date().toLocaleTimeString(),
        message: `共 ${petNeeded.length} 个账号需要宠物挑战，开始 ${CAMP_DEFAULTS.petRounds} 轮`,
        type: "info",
      });
      await batchCampChallengePet();
    }

    // 领取任务奖励
    await batchCampClaimTasks();
  };

  /**
   * 一键营地挑战宠物
   */
  const batchCampChallengePet = async () => {
    if (selectedTokens.value.length === 0) return;
    isRunning.value = true;
    shouldStop.value = false;

    selectedTokens.value.forEach((id) => {
      tokenStatus.value[id] = "waiting";
    });

    const maxRounds = 3;
    for (let round = 1; round <= maxRounds; round++) {
      if (shouldStop.value) break;

      const taskPromises = selectedTokens.value.map(async (tokenId) => {
        if (shouldStop.value) return;
        tokenStatus.value[tokenId] = "running";
        const token = tokens.value.find((t) => t.id === tokenId);
        try {
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `=== 营地挑战宠物 ${token.name} (第${round}/${maxRounds}轮) ===`,
            type: "info",
          });
          await ensureConnection(tokenId);
          if (shouldStop.value) return;

          // 获取我方阵容配置
          const [presetTeamResult, roleInfoResult] = await Promise.all([
            tokenStore.sendMessageWithPromise(
              tokenId,
              "presetteam_getinfo",
              {},
              5000,
            ),
            tokenStore.sendMessageWithPromise(
              tokenId,
              "role_getroleinfo",
              {},
              15000,
            ),
          ]);

          const lordWeaponId = roleInfoResult?.role?.lordWeaponId || 0;

          // 解析阵容数据，优先使用竞技场阵容
          const tokenSettings = loadSettings ? loadSettings(tokenId) : {};
          const formationId = String(tokenSettings?.arenaFormation || 1);
          const root =
            presetTeamResult?.presetTeamInfo?.presetTeamInfo ||
            presetTeamResult?.presetTeamInfo ||
            {};
          const teamInfoData =
            root[formationId]?.teamInfo || root["1"]?.teamInfo || {};

          const battleTeam = {};
          for (const [pos, hero] of Object.entries(teamInfoData)) {
            const hid = hero?.heroId ?? hero?.id;
            if (hid) {
              battleTeam[pos] = Number(hid);
            }
          }

          if (Object.keys(battleTeam).length === 0) {
            throw new Error(`无法获取阵容${formationId}数据`);
          }

          const teamSetParams = {
            lordWeaponId,
            petUId: "",
            battleTeam,
          };

          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 使用阵容${formationId}: ${Object.values(battleTeam).join(", ")}`,
            type: "info",
          });

          // 挑战宠物
          const attackRes = await tokenStore.sendMessageWithPromise(
            tokenId,
            "club_attackmonster",
            {
              useItem: false,
              teamSetParams,
            },
            8000,
          );

          const battleResult =
            attackRes?.battleData?.result?.accept?.ext?.curHP;
          const isWin = battleResult === 0;
          const rewardCount = attackRes?.reward?.length || 0;

          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 挑战宠物${isWin ? "胜利" : "失败"}${rewardCount > 0 ? ` (获得${rewardCount}个奖励)` : ""}`,
            type: isWin ? "success" : "error",
          });

          tokenStatus.value[tokenId] = "completed";
        } catch (error) {
          console.error(error);
          tokenStatus.value[tokenId] = "failed";
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 营地挑战宠物失败: ${error.message || "未知错误"}`,
            type: "error",
          });
        } finally {
          tokenStore.closeWebSocketConnection(tokenId);
          releaseConnectionSlot();
          addLog({
            time: new Date().toLocaleTimeString(),
            message: `${token.name} 连接已关闭`,
            type: "info",
          });
        }
      });

      await Promise.all(taskPromises);
    }

    isRunning.value = false;
    currentRunningTokenId.value = null;
    message.success("批量营地挑战宠物结束");

    // 领取任务奖励
    await batchCampClaimTasks();
  };

  /**
   * 领取营地挑战任务奖励
   * 通过 role_getroleinfo 获取 siege.taskProgress 和 siege.taskClaimedMap
   * taskProgress: 1/2/3 是3个区域(值为1可领取), 4是挑战3次(值>=3可领取)
   * taskClaimedMap 中已有的 key 表示已领取
   */
  const batchCampClaimTasks = async () => {
    if (selectedTokens.value.length === 0) return;
    isRunning.value = true;
    shouldStop.value = false;

    selectedTokens.value.forEach((id) => {
      tokenStatus.value[id] = "waiting";
    });

    const taskPromises = selectedTokens.value.map(async (tokenId) => {
      if (shouldStop.value) return;
      tokenStatus.value[tokenId] = "running";
      const token = tokens.value.find((t) => t.id === tokenId);
      try {
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `=== 开始领取营地任务奖励: ${token.name} ===`,
          type: "info",
        });
        await ensureConnection(tokenId);
        if (shouldStop.value) return;

        await tokenStore.sendMessageWithPromise(
          tokenId,
          "club_getinfo",
          {},
          15000,
        );

        let claimedCount = 0;
        for (const confId of [1, 2, 3, 4]) {
          if (shouldStop.value) break;
          try {
            await tokenStore.sendMessageWithPromise(
              tokenId,
              "club_taskclaim",
              { confId },
              5000,
            );
            claimedCount++;
            addLog({
              time: new Date().toLocaleTimeString(),
              message: `${token.name} 成功领取任务 ${confId} 奖励`,
              type: "success",
            });
          } catch (err) {
            addLog({
              time: new Date().toLocaleTimeString(),
              message: `${token.name} 领取任务 ${confId} 失败: ${err.message || "未知错误"}`,
              type: "error",
            });
          }
        }

        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 营地任务奖励领取完成，共领取 ${claimedCount} 个`,
          type: "info",
        });

        tokenStatus.value[tokenId] = "completed";
      } catch (error) {
        console.error(error);
        tokenStatus.value[tokenId] = "failed";
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 领取营地任务奖励失败: ${error.message || "未知错误"}`,
          type: "error",
        });
      } finally {
        tokenStore.closeWebSocketConnection(tokenId);
        releaseConnectionSlot();
        addLog({
          time: new Date().toLocaleTimeString(),
          message: `${token.name} 连接已关闭`,
          type: "info",
        });
      }
    });

    await Promise.all(taskPromises);
    isRunning.value = false;
    currentRunningTokenId.value = null;
    message.success("批量领取营地任务奖励结束");
  };

  /**
   * 手动触发时登记"任务占用"：推关据此让路，避免两边抢同一个 socket。
   * 定时任务执行时已由调度层登记，这里检测到 taskRunning 就不重复登记。
   * @param {string} label 任务名。
   * @param {Function} fn 原任务函数。
   * @returns {Function} 包装后的任务函数。
   */
  const withTaskGuard =
    (label, fn) =>
    async (...args) => {
      const own = !runtimeCoordinator.snapshot().taskRunning;
      if (own)
        runtimeCoordinator.markTaskStart(label, selectedTokens.value, {
          slotDemand: 2,
        });
      try {
        return await fn(...args);
      } finally {
        if (own) runtimeCoordinator.markTaskEnd();
      }
    };

  return {
    batchCampChallenge: withTaskGuard("营地挑战", batchCampChallenge),
    batchCampChallengePet: withTaskGuard("营地挑战宠物", batchCampChallengePet),
    batchCampClaimTasks: withTaskGuard("领取营地奖励", batchCampClaimTasks),
  };
}
