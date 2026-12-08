const { cryptoAesEncrypt, cryptoRSAEncrypt } = require('../util');

/**
 * 账号已登录设备列表
 *
 * 酷狗 /v2/get_dev 返回的 data.li 每项里有 app（平台文案）和 appid，
 * 但历史上客户端只能拿到这些原始字段、认不出是哪端客户端。
 * 这里补两个归一化字段，前端不再自己猜：
 *   - appid      统一成字符串，便于按 3116/3166（概念版）、1001/1002/1005（标准版）分流
 *   - is_current 由请求 cookie 的 KUGOU_API_MID 比对得出，标出本机这条
 */
module.exports = (params, useAxios) => {
  const clienttime_ms = parseInt(new Date().getTime());
  const encrypt = cryptoAesEncrypt({ token: params.token || params.cookie?.token });
  const dataMap = {
    plat: 1,
    userid: params.userid || params.cookie?.userid || 0,
    clienttime_ms,
    pk: cryptoRSAEncrypt({ clienttime_ms, key: encrypt.key }).toUpperCase(),
    params: encrypt.str,
  };

  const currentMid = String(params?.cookie?.KUGOU_API_MID ?? '').trim();

  return useAxios({
    baseURL: 'https://userinfoservice.kugou.com',
    url: '/v2/get_dev',
    encryptType: 'android',
    method: 'POST',
    data: dataMap,
    cookie: params?.cookie || {},
  }).then((resp) => {
    const list = resp?.body?.data?.li;
    if (Array.isArray(list)) {
      resp.body.data.li = list.map((item) => {
        const mid = String(item?.mid ?? '').trim();
        return {
          ...item,
          appid: String(item?.appid ?? ''),
          is_current: Boolean(currentMid && mid && mid === currentMid),
        };
      });
    }
    return resp;
  });
};
