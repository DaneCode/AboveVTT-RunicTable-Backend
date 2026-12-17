const db = new (require('sqlite3').Database)('/var/lib/abovevtt/data.sqlite')
const sockets = exports.sockets = new Map()
const sql = (query, ...args) => new Promise((resolve, reject) =>
  db.all(query, args, (err, rows) => err ? reject(err) : resolve(rows)))
exports.ready = async () => {
  await sql('CREATE TABLE IF NOT EXISTS records(campaign TEXT, id TEXT, doc TEXT, PRIMARY KEY(campaign,id))')
  await sql("DELETE FROM records WHERE id GLOB 'conn#*'")
}
exports.sql = sql
const request = promise => ({promise: () => promise})
class DocumentClient {
  put({Item}) {
    return request(sql('INSERT OR REPLACE INTO records VALUES(?,?,?)',
      Item.campaignId, Item.objectId, JSON.stringify(Item)).then(() => ({})))
  }
  delete({Key}) {
    return request(sql('DELETE FROM records WHERE campaign=? AND id=?', Key.campaignId, Key.objectId))
  }
  get({Key}) {
    return request(sql('SELECT doc FROM records WHERE campaign=? AND id=?', Key.campaignId, Key.objectId)
      .then(rows => rows.length ? {Item: JSON.parse(rows[0].doc)} : {}))
  }
  query({IndexName, ExpressionAttributeValues: v}) {
    const rows = IndexName === 'connectionIds'
      ? sql("SELECT doc FROM records WHERE id GLOB 'conn#*' AND json_extract(doc,'$.connectionId')=?", v[':connectionId'])
      : IndexName === 'sceneProperties'
      ? sql("SELECT doc FROM records WHERE campaign=? AND json_extract(doc,'$.sceneId') IS NOT NULL ORDER BY json_extract(doc,'$.sceneId')", v[':hkey'])
      : sql('SELECT doc FROM records WHERE campaign=? AND instr(id,?)=1 ORDER BY id', v[':hkey'], v[':skey'])
    return request(rows.then(result => {
      const Items = result.map(row => JSON.parse(row.doc))
      return {Items, Count: Items.length, ScannedCount: Items.length}
    }))
  }
  batchWrite({RequestItems}) {
    return request(Promise.all(Object.values(RequestItems).flat().map(op =>
      (op.PutRequest ? this.put(op.PutRequest) : this.delete(op.DeleteRequest)).promise())))
  }
}
exports.DynamoDB = {DocumentClient}
exports.ApiGatewayManagementApi = class {
  postToConnection({ConnectionId, Data}) {
    return request(new Promise((resolve, reject) => {
      const socket = sockets.get(ConnectionId)
      if (socket && (!require("./keys").lookup(socket.user.id) || socket.bufferedAmount > 2097152)) socket.terminate()
      if (socket?.user.role === "player") {
        const msg = JSON.parse(Data)
        if (msg.eventType !== "custom/myVTT/fetchscene" || !require("./keys").valid(msg.data?.sceneid)) return resolve()
        Data = JSON.stringify({eventType:msg.eventType,data:{sceneid:msg.data.sceneid}})
      }
      if (!socket || socket.readyState !== 1) return reject({statusCode: 410})
      socket.send(Data, err => err ? reject(err) : resolve())
    }))
  }
  deleteConnection({ConnectionId}) {
    sockets.get(ConnectionId)?.close()
    return request(Promise.resolve())
  }
}
